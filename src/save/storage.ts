import { finalTick, tickMicros } from '../sim/time'
import { decodeCheckpoint, type Snapshot } from './snapshot'

const database = 'evolution'
const gamesStore = 'games'
const metadataStore = 'saveMetadata'
const timeoutMs = 5_000

interface Position {
  tick: number
  carryMicros: number
}

interface Metadata {
  generation: number
  tick?: number
  carryMicros?: number
}

function watch(signal: AbortSignal, expire: () => void, cancel: () => void) {
  const timer = setTimeout(expire, timeoutMs)
  signal.addEventListener('abort', cancel, { once: true })
  return () => {
    clearTimeout(timer)
    signal.removeEventListener('abort', cancel)
  }
}

function abort(transaction: IDBTransaction | null) {
  try {
    transaction?.abort()
  } catch (error) {
    // The transaction may have ended before its completion event arrived.
    if (!(error instanceof DOMException && error.name === 'InvalidStateError')) throw error
  }
}

export function openStorage(signal: AbortSignal): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const factory = globalThis.indexedDB
    if (!factory) throw new Error('В этом браузере недоступны локальные сохранения.')
    const request = factory.open(database, 1)
    let failed = false
    const cleanup = watch(signal,
      () => fail(new Error('Браузер не открыл хранилище сохранений вовремя.')),
      () => fail(signal.reason))

    function fail(error: unknown) {
      failed = true
      cleanup()
      reject(error)
    }

    request.onblocked = () => fail(new Error('Хранилище сохранений заблокировано другой вкладкой.'))
    request.onerror = () => fail(request.error)
    request.onupgradeneeded = () => {
      if (failed) {
        abort(request.transaction)
        return
      }
      try {
        request.result.createObjectStore(gamesStore)
        request.result.createObjectStore(metadataStore)
      } catch (error) {
        fail(error)
        abort(request.transaction)
      }
    }
    request.onsuccess = () => {
      cleanup()
      if (failed) request.result.close()
      else resolve(request.result)
    }
  })
}

interface Stores {
  games: IDBObjectStore
  metadata: IDBObjectStore
  read<T>(request: IDBRequest<T>, receive: (value: T) => void): void
}

function validPosition(tick: number, carryMicros: number) {
  return Number.isSafeInteger(tick) && tick >= 0 && tick <= finalTick
    && Number.isSafeInteger(carryMicros) && carryMicros >= 0
    && (tick === finalTick ? carryMicros === 0 : carryMicros < tickMicros)
}

function generationOf(metadata: Metadata | undefined) {
  if (metadata === undefined) return 0
  if (!Number.isSafeInteger(metadata?.generation) || metadata.generation < 0) {
    throw new Error('Поколение сохранения повреждено.')
  }
  return metadata.generation
}

function readMetadata(stores: Stores, seed: string, receive: (value: Metadata | undefined) => void) {
  stores.read<Metadata | undefined>(stores.metadata.get(seed), metadata => {
    generationOf(metadata)
    if (metadata && (metadata.tick === undefined ? metadata.carryMicros !== undefined
      : !validPosition(metadata.tick, carryOf(metadata)))) {
      throw new Error('Метаданные сохранения повреждены.')
    }
    receive(metadata)
  })
}

function carryOf(entry: { carryMicros?: number }) {
  const { carryMicros = 0 } = entry
  return carryMicros
}

function transact<T>(
  db: IDBDatabase,
  signal: AbortSignal,
  mode: IDBTransactionMode,
  run: (stores: Stores, result: (value: T) => void) => void,
): Promise<T> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const transaction = db.transaction([gamesStore, metadataStore], mode)
    const cleanup = watch(signal,
      () => fail(new Error('Хранилище сохранений не ответило вовремя.')),
      () => fail(signal.reason))
    let result: T

    function fail(error: unknown) {
      cleanup()
      reject(error)
      abort(transaction)
    }

    transaction.onabort = () => {
      cleanup()
      reject(transaction.error)
    }
    transaction.oncomplete = () => {
      cleanup()
      resolve(result)
    }
    function read<Value>(request: IDBRequest<Value>, receive: (value: Value) => void) {
      request.onsuccess = () => {
        try {
          receive(request.result)
        } catch (error) {
          fail(error)
        }
      }
    }

    try {
      run({ games: transaction.objectStore(gamesStore), metadata: transaction.objectStore(metadataStore), read },
        value => { result = value })
    } catch (error) {
      fail(error)
    }
  })
}

// Before visit tracking, saves had no timestamps. Only a single other world
// is unambiguous. Read keys, never the large recordings, for this lookup.
export async function onlyOtherSavedWorld(seed: string, signal: AbortSignal) {
  const db = await openStorage(signal)
  try {
    signal.throwIfAborted()
    const keys = await transact<IDBValidKey[]>(db, signal, 'readonly', ({ games, read }, result) => {
      read(games.getAllKeys(undefined, 3), result)
    })
    const others = keys.filter(key => key !== seed)
    if (others.length === 1 && typeof others[0] === 'string') return others[0]
  } finally {
    db.close()
  }
}

export function readCheckpoint(db: IDBDatabase, signal: AbortSignal, seed: string) {
  return transact<{ metadata: Metadata | undefined; snapshot: unknown }>(db, signal, 'readonly', (stores, result) => {
    readMetadata(stores, seed, metadata => {
      stores.read<unknown>(stores.games.get(seed), snapshot => result({ metadata, snapshot }))
    })
  })
}

export function clearCheckpoint(db: IDBDatabase, signal: AbortSignal, seed: string): Promise<number> {
  return transact(db, signal, 'readwrite', (stores, result) => {
    stores.read<Metadata | undefined>(stores.metadata.get(seed), head => {
      const generation = generationOf(head) + 1
      if (!Number.isSafeInteger(generation)) throw new Error('Не удалось создать новое поколение сохранения.')
      stores.metadata.put({ generation } satisfies Metadata, seed)
      stores.games.delete(seed)
      result(generation)
    })
  })
}

export function writeCheckpoint(db: IDBDatabase, signal: AbortSignal, snapshot: Snapshot, knownGeneration?: number) {
  const { seed, tick, endTick } = snapshot.state
  const carryMicros = carryOf(snapshot)
  // Both stores are locked by the same transaction, including across tabs.
  return transact<{ generation: number; newer: boolean }>(db, signal, 'readwrite', (stores, result) => {
    if (!validPosition(tick, carryMicros)) throw new Error('Неверная позиция для сохранения партии.')
    const { games, metadata, read } = stores
    readMetadata(stores, seed, head => {
      const generation = head?.generation ?? 0
      if (knownGeneration !== undefined && generation !== knownGeneration) {
        throw new Error('Сохранение сброшено в другой вкладке. Эта партия больше не сохраняется.')
      }

      function write(stored?: Position) {
        const order = stored ? (stored.tick - tick || stored.carryMicros - carryMicros) : -1
        if (head && order === 0) {
          // Acknowledging a checkpoint without writing requires checking the actual snapshot.
          read<unknown>(games.get(seed), previous => {
            const point = decodeCheckpoint(previous)
            if (point.state.seed !== seed || point.state.endTick !== endTick
              || point.state.tick !== tick || point.carryMicros !== carryMicros) {
              throw new Error('Метаданные не совпадают со снимком партии. Начните новый мир.')
            }
            result({ generation, newer: false })
          })
          return
        }
        if (order < 0) games.put(snapshot, seed)
        if (!head || order < 0) {
          const latest = stored && order >= 0 ? stored : { tick, carryMicros }
          metadata.put({ generation, ...latest } satisfies Metadata, seed)
        }
        result({ generation, newer: order > 0 })
      }

      if (head) {
        write(head.tick === undefined ? undefined : { tick: head.tick, carryMicros: carryOf(head) })
      } else {
        // Check a slot without metadata once before recording its first checkpoint.
        read<Partial<Snapshot> | undefined>(games.get(seed), previous => {
          const stored = previous?.state
          const lastCarry = previous ? carryOf(previous) : 0
          if (previous !== undefined && (previous?.schemaVersion !== snapshot.schemaVersion
            || previous?.rulesVersion !== snapshot.rulesVersion || stored?.seed !== seed || stored.endTick !== endTick
            || !validPosition(stored.tick, lastCarry))) {
            throw new Error('Сохранение изменилось и больше не совместимо с этой партией.')
          }
          write(stored && { tick: stored.tick, carryMicros: lastCarry })
        })
      }
    })
  })
}
