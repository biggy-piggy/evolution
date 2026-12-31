import type { SimState } from '../sim/engine'
import type { SaveStatus } from '../sim/protocol'
import type { RuntimeCheckpoint } from '../sim/runtime'
import { finalTick } from '../sim/time'
import { decodeCheckpoint, encode } from './snapshot'
import { clearCheckpoint, openStorage, readCheckpoint, writeCheckpoint } from './storage'

function warning(error: unknown) {
  if (error instanceof DOMException) {
    if (error.name === 'QuotaExceededError') return 'Недостаточно места для сохранения партии.'
    if (error.name === 'SecurityError') return 'Браузер запретил доступ к локальным сохранениям.'
  } else if (error instanceof Error && error.constructor === Error && error.message) {
    return error.message
  }
  return 'Не удалось получить доступ к сохранению партии.'
}

export function createCheckpoints(seed: string, notify: (status: SaveStatus) => void) {
  const lifetime = new AbortController()
  const { signal } = lifetime
  let db: IDBDatabase | undefined
  let generation: number | undefined
  let pending = Promise.resolve()

  function report(status: SaveStatus) {
    try {
      notify(status)
    } catch {
      // Status delivery must not interrupt the Worker.
    }
  }

  function close() {
    lifetime.abort()
    db?.close()
    db = undefined
  }

  function disable(error: unknown) {
    if (signal.aborted) return
    close()
    report({ kind: 'warning', message: warning(error) })
  }

  async function connect() {
    if (db) return db
    const opened = await openStorage(signal)
    if (signal.aborted) {
      opened.close()
      signal.throwIfAborted()
    }
    db = opened
    db.onversionchange = () => disable(new Error('Другая вкладка обновляет хранилище сохранений.'))
    db.onclose = () => disable(new Error('Браузер закрыл хранилище сохранений.'))
    return db
  }

  function enqueue<T>(operation: () => Promise<T>): Promise<T | undefined> {
    const result = pending.then(async () => {
      if (signal.aborted) return
      try {
        return await operation()
      } catch (error) {
        disable(error)
      }
    })
    pending = result.then(() => undefined)
    return result
  }

  function load(fresh: boolean): Promise<RuntimeCheckpoint | undefined> {
    return enqueue(async () => {
      const connection = await connect()
      if (fresh) {
        generation = await clearCheckpoint(connection, signal, seed)
        return
      }
      const { metadata, snapshot } = await readCheckpoint(connection, signal, seed)
      if (signal.aborted) return
      const point = snapshot === undefined ? undefined : decodeCheckpoint(snapshot)
      if (metadata && (metadata.tick !== point?.state.tick
        || (metadata.carryMicros ?? 0) !== (point?.carryMicros ?? 0))) {
        throw new Error('Метаданные не совпадают со снимком партии. Начните новый мир.')
      }
      generation = metadata?.generation ?? 0
      if (!point) return
      const { state } = point
      if (state.seed !== seed || state.endTick !== finalTick) {
        throw new Error('Сохранение относится к другому миру или режиму игры.')
      }
      report({ kind: 'restored', tick: state.tick })
      return point
    })
  }

  async function save(state: SimState, carryMicros = 0, pauseId?: number, recording?: RuntimeCheckpoint['recording']): Promise<void> {
    if (state.seed !== seed || state.endTick !== finalTick) return
    await enqueue(async () => {
      const connection = await connect()
      const snapshot = encode(state, state.tick === finalTick ? 0 : carryMicros, recording)
      const stored = await writeCheckpoint(connection, signal, snapshot, generation)
      if (signal.aborted) return
      generation = stored.generation
      if (stored.newer) report({ kind: 'warning', message: 'В другой вкладке есть более новое сохранение.' })
      else report({ kind: 'saved', tick: state.tick, ...(pauseId !== undefined && { pauseId }) })
    })
  }

  return { load, save, close }
}
