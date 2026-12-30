import { afterEach, expect, it, vi } from 'vitest'
import { eyra } from '../sim/crossing'
import { advance, newGame } from '../sim/engine'
import { finalTick } from '../sim/time'
import { createCheckpoints } from './checkpoints'
import { encode } from './snapshot'

const world = newGame('eyra')
const stateAt = (tick: number) => advance(world, tick)

function request() {
  return {
    result: undefined as unknown,
    onsuccess: undefined as (() => void) | undefined,
    succeed(value?: unknown) {
      this.result = value
      this.onsuccess?.()
    },
  }
}

function transaction() {
  const read = request()
  const metadataRead = request()
  const store = {
    get: vi.fn(() => read),
    put: vi.fn(),
    delete: vi.fn(),
  }
  const metadata = { get: vi.fn(() => metadataRead), put: vi.fn() }
  const tx = {
    objectStore: vi.fn((name: string) => name === 'games' ? store : metadata),
    oncomplete: undefined as (() => void) | undefined,
    onabort: undefined as (() => void) | undefined,
    abort: vi.fn(() => tx.onabort?.()),
    error: null as DOMException | null,
    complete() { this.oncomplete?.() },
  }
  return { tx, store, metadata, read, metadataRead }
}

function setup() {
  const transactions: ReturnType<typeof transaction>[] = []
  const db = {
    transaction: vi.fn(() => {
      const current = transaction()
      transactions.push(current)
      return current.tx
    }),
    createObjectStore: vi.fn(),
    close: vi.fn(),
  }
  const open = vi.fn(() => ({
    ...request(),
    onblocked: undefined as (() => void) | undefined,
    onupgradeneeded: undefined as (() => void) | undefined,
  }))
  vi.stubGlobal('indexedDB', { open })
  async function opening(index = 0) {
    await vi.waitFor(() => expect(open.mock.results[index]).toBeDefined())
    return open.mock.results[index].value
  }
  async function connect(index = 0, upgrade = false) {
    const connection = await opening(index)
    if (upgrade) {
      connection.result = db
      connection.onupgradeneeded?.()
    }
    connection.succeed(db)
  }
  async function access(index: number) {
    await vi.waitFor(() => expect(transactions[index]).toBeDefined())
    return transactions[index]
  }
  return { db, open, opening, connect, access }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('пишет нативный снимок отдельным ключом и сообщает о записи и чтении после oncomplete', async () => {
  const { db, open, connect, access } = setup()
  const notify = vi.fn()
  const checkpoints = createCheckpoints(world.seed, notify)
  const part = stateAt(1)
  const state = { ...part, seasonalMap: part.map, map: { ...part.map, hazards: new Set([0]) } }
  const saving = checkpoints.save(state)
  const saveComplete = vi.fn()
  void saving.then(saveComplete)
  await connect(0, true)
  expect(open).toHaveBeenCalledWith('evolution', 1)
  expect(db.createObjectStore).toHaveBeenCalledWith('games')
  const write = await access(0)
  expect(db.transaction).toHaveBeenLastCalledWith(['games', 'saveMetadata'], 'readwrite')
  expect(write.metadata.get).toHaveBeenCalledWith(world.seed)
  write.metadataRead.succeed()
  expect(write.store.get).toHaveBeenCalledWith(world.seed)
  write.read.succeed()
  expect(write.store.put).toHaveBeenCalledWith(encode(state), world.seed)
  expect(write.metadata.put).toHaveBeenCalledWith({ generation: 0, tick: 1, carryMicros: 0 }, world.seed)
  const snapshot = write.store.put.mock.calls[0][0]
  expect(snapshot.state).toBe(state)
  await Promise.resolve()
  expect(saveComplete).not.toHaveBeenCalled()
  expect(notify).not.toHaveBeenCalled()
  write.tx.complete()
  await saving
  expect(notify).toHaveBeenLastCalledWith({ kind: 'saved', tick: 1 })

  const loading = checkpoints.load(false)
  const loadComplete = vi.fn()
  void loading.then(loadComplete)
  const read = await access(1)
  expect(db.transaction).toHaveBeenLastCalledWith(['games', 'saveMetadata'], 'readonly')
  read.metadataRead.succeed({ generation: 0, tick: 1 })
  const { carryMicros: _carryMicros, ...legacySnapshot } = structuredClone(snapshot)
  read.read.succeed(legacySnapshot)
  await Promise.resolve()
  expect(loadComplete).not.toHaveBeenCalled()
  expect(notify).toHaveBeenCalledTimes(1)
  expect(read.store.get).toHaveBeenCalledWith(world.seed)
  read.tx.complete()
  const restored = await loading
  expect(restored).toHaveProperty('state.map.hazards', new Set([0]))
  expect(restored?.carryMicros).toBe(0)
  expect(notify).toHaveBeenLastCalledWith({ kind: 'restored', tick: 1 })
  checkpoints.close()
})

it('удаляет только ключ новой партии и отклоняет записи другого мира и короткой B', async () => {
  const { db, open, connect, access } = setup()
  const notify = vi.fn()
  const checkpoints = createCheckpoints(world.seed, notify)
  await checkpoints.save({ ...world, seed: 'other' })
  await checkpoints.save({ ...world, endTick: 10_800 })
  expect(open).not.toHaveBeenCalled()

  const loading = checkpoints.load(true)
  const saving = checkpoints.save(stateAt(1))
  await connect()
  const clear = await access(0)
  clear.metadataRead.succeed()
  expect(clear.store.delete).toHaveBeenCalledExactlyOnceWith(world.seed)
  expect(clear.metadata.put).toHaveBeenCalledExactlyOnceWith({ generation: 1 }, world.seed)
  expect(db.transaction).toHaveBeenCalledTimes(1)
  expect(notify).not.toHaveBeenCalled()
  clear.tx.complete()
  expect(await loading).toBeUndefined()
  const write = await access(1)
  write.metadataRead.succeed({ generation: 1 })
  expect(write.store.get).not.toHaveBeenCalled()
  write.tx.complete()
  await saving
  expect(notify).toHaveBeenCalledExactlyOnceWith({ kind: 'saved', tick: 1 })
  checkpoints.close()
})

it('предупреждает о более новом сохранении и подтверждает равный тик без перезаписи', async () => {
  const { connect, access } = setup()
  const notify = vi.fn()
  const checkpoints = createCheckpoints(world.seed, notify)
  const saving = checkpoints.save(stateAt(4))
  await connect()
  const stale = await access(0)
  stale.metadataRead.succeed({ generation: 0, tick: 6 })
  expect(notify).not.toHaveBeenCalled()
  stale.tx.complete()
  await saving
  expect(stale.store.get).not.toHaveBeenCalled()
  expect(stale.store.put).not.toHaveBeenCalled()
  expect(notify).toHaveBeenCalledExactlyOnceWith({ kind: 'warning', message: expect.stringContaining('более новое') })

  const savingEqual = checkpoints.save(stateAt(6), 0, 0)
  const equal = await access(1)
  equal.metadataRead.succeed({ generation: 0, tick: 6 })
  equal.read.succeed(encode(stateAt(6)))
  expect(notify).toHaveBeenCalledTimes(1)
  equal.tx.complete()
  await savingEqual
  expect(equal.store.put).not.toHaveBeenCalled()
  expect(notify).toHaveBeenLastCalledWith({ kind: 'saved', tick: 6, pauseId: 0 })
  checkpoints.close()
})

it('не подтверждает паузу после порчи метаданных в работающей партии', async () => {
  const { db, connect, access } = setup()
  const notify = vi.fn()
  const checkpoints = createCheckpoints(world.seed, notify)
  const snapshot = encode(stateAt(100))
  const loading = checkpoints.load(false)
  await connect()
  const read = await access(0)
  read.metadataRead.succeed({ generation: 1, tick: 100 })
  read.read.succeed(snapshot)
  read.tx.complete()
  expect((await loading)?.state.tick).toBe(100)

  const state = stateAt(300)
  const saving = checkpoints.save(state, 0, 7)
  const paused = await access(1)
  paused.metadataRead.succeed({ generation: 1, tick: 300 })
  paused.read.succeed(snapshot)
  expect(paused.tx.abort).toHaveBeenCalledOnce()
  await saving
  expect(notify.mock.calls.map(([status]) => status)).toEqual([
    { kind: 'restored', tick: 100 },
    { kind: 'warning', message: expect.stringContaining('не совпадают') },
  ])
  expect(paused.store.get).toHaveBeenCalledExactlyOnceWith(world.seed)
  expect(paused.store.put).not.toHaveBeenCalled()
  expect(paused.metadata.put).not.toHaveBeenCalled()
  await checkpoints.save(state, 0, 8)
  expect(db.transaction).toHaveBeenCalledTimes(2)
})

it('после автосохранения записывает больший остаток того же тика и подтверждает паузу после фиксации', async () => {
  const { connect, access } = setup()
  const notify = vi.fn()
  const checkpoints = createCheckpoints(world.seed, notify)
  const state = stateAt(6)
  const automatic = checkpoints.save(state, 10_000)
  await connect()
  const first = await access(0)
  first.metadataRead.succeed({ generation: 1, tick: 5, carryMicros: 90_000 })
  expect(first.store.get).not.toHaveBeenCalled()
  first.tx.complete()
  await automatic

  const pause = checkpoints.save(state, 40_000, 5)
  const second = await access(1)
  second.metadataRead.succeed(first.metadata.put.mock.calls[0][0])
  expect(second.store.get).not.toHaveBeenCalled()
  expect(second.store.put).toHaveBeenCalledExactlyOnceWith(encode(state, 40_000), world.seed)
  expect(second.metadata.put).toHaveBeenCalledExactlyOnceWith({ generation: 1, tick: 6, carryMicros: 40_000 }, world.seed)
  expect(notify).toHaveBeenCalledExactlyOnceWith({ kind: 'saved', tick: 6 })
  second.tx.complete()
  await pause
  expect(notify).toHaveBeenLastCalledWith({ kind: 'saved', tick: 6, pauseId: 5 })

  const old = checkpoints.save(state, 25_000, 6)
  const stale = await access(2)
  const latest = second.metadata.put.mock.calls[0][0]
  stale.metadataRead.succeed(latest)
  stale.tx.complete()
  await old
  expect(stale.store.put).not.toHaveBeenCalled()
  expect(notify).toHaveBeenLastCalledWith({ kind: 'warning', message: expect.stringContaining('более новое') })

  const loading = checkpoints.load(false)
  const read = await access(3)
  read.metadataRead.succeed(latest)
  read.read.succeed(second.store.put.mock.calls[0][0])
  read.tx.complete()
  const restored = await loading
  expect(restored?.state.tick).toBe(6)
  expect(restored?.carryMicros).toBe(40_000)
  checkpoints.close()
})

it('обнуляет остаток при финальном сохранении', async () => {
  const { connect, access } = setup()
  const notify = vi.fn()
  const checkpoints = createCheckpoints(world.seed, notify)
  const state = { ...world, tick: finalTick }
  const saving = checkpoints.save(state, 99_999)
  await connect()
  const write = await access(0)
  write.metadataRead.succeed({ generation: 0, tick: finalTick - 1, carryMicros: 99_999 })
  write.tx.complete()
  await saving
  expect(write.store.put).toHaveBeenCalledExactlyOnceWith(encode(state, 0), world.seed)
  expect(write.metadata.put).toHaveBeenCalledExactlyOnceWith({ generation: 0, tick: finalTick, carryMicros: 0 }, world.seed)
  expect(notify).toHaveBeenCalledExactlyOnceWith({ kind: 'saved', tick: finalTick })
  checkpoints.close()
})

it('отклоняет старого владельца, когда новая партия уже обогнала его сохранение', async () => {
  const { db, connect, access } = setup()
  const oldNotify = vi.fn()
  const old = createCheckpoints(world.seed, oldNotify)
  const previous = old.load(false)
  await connect()
  const read = await access(0)
  read.metadataRead.succeed({ generation: 0, tick: 40 })
  read.read.succeed(encode(stateAt(40)))
  read.tx.complete()
  expect((await previous)?.state.tick).toBe(40)

  const current = createCheckpoints(world.seed, vi.fn())
  const loading = current.load(true)
  await connect(1)
  const clear = await access(1)
  clear.metadataRead.succeed({ generation: 0, tick: 40 })
  clear.tx.complete()
  await loading

  const saving = current.save(stateAt(70))
  const write = await access(2)
  write.metadataRead.succeed(clear.metadata.put.mock.calls[0][0])
  write.tx.complete()
  await saving
  expect(write.metadata.put).toHaveBeenCalledWith({ generation: 1, tick: 70, carryMicros: 0 }, world.seed)

  const stale = old.save(stateAt(110))
  const rejected = await access(3)
  rejected.metadataRead.succeed(write.metadata.put.mock.calls[0][0])
  await stale
  expect(rejected.tx.abort).toHaveBeenCalledOnce()
  expect(rejected.store.put).not.toHaveBeenCalled()
  expect(oldNotify).toHaveBeenLastCalledWith({ kind: 'warning', message: expect.stringContaining('сброшено') })
  await old.save(stateAt(120))
  expect(db.transaction).toHaveBeenCalledTimes(4)
  current.close()

  const reloaded = createCheckpoints(world.seed, vi.fn())
  const restoring = reloaded.load(false)
  await connect(2)
  const stored = await access(4)
  stored.metadataRead.succeed(write.metadata.put.mock.calls[0][0])
  stored.read.succeed(write.store.put.mock.calls[0][0])
  stored.tx.complete()
  expect((await restoring)?.state.tick).toBe(70)
  reloaded.close()
})

it.each([
  ['чужой seed', () => encode(newGame('other')), 'другому миру'],
  ['короткая B', () => encode(eyra(80)), 'режиму игры'],
  ['несовместимая версия', () => ({ ...encode(world), rulesVersion: 999 }), 'несовместимо'],
] as const)('отклоняет сохранение с ошибкой «%s» и отключает запись для этой партии', async (_label, snapshot, message) => {
  const { db, connect, access } = setup()
  const notify = vi.fn()
  const checkpoints = createCheckpoints(world.seed, notify)
  const loading = checkpoints.load(false)
  await connect()
  const read = await access(0)
  read.metadataRead.succeed()
  read.read.succeed(snapshot())
  read.tx.complete()
  expect(await loading).toBeUndefined()
  expect(notify).toHaveBeenCalledExactlyOnceWith({ kind: 'warning', message: expect.stringContaining(message) })
  await checkpoints.save(stateAt(1))
  expect(db.transaction).toHaveBeenCalledTimes(1)
})

it.each([
  ['тик 300 у снимка тика 100', { generation: 1, tick: 300 }, 0],
  ['тик совпал, остаток расходится', { generation: 1, tick: 100, carryMicros: 2_000 }, 1_000],
  ['тик без снимка', { generation: 1, tick: 300 }, undefined],
  ['снимок в слоте после сброса', { generation: 1 }, 0],
] as const)('при расхождении «%s» предупреждает и отключает запись', async (_label, metadata, carryMicros) => {
  const { db, connect, access } = setup()
  const notify = vi.fn()
  const checkpoints = createCheckpoints(world.seed, notify)
  const loading = checkpoints.load(false)
  await connect()
  const read = await access(0)
  read.metadataRead.succeed(metadata)
  read.read.succeed(carryMicros === undefined ? undefined : encode(stateAt(100), carryMicros))
  read.tx.complete()
  expect(await loading).toBeUndefined()
  await checkpoints.save(stateAt(300))
  expect(db.transaction).toHaveBeenCalledTimes(1)
  expect(notify).toHaveBeenCalledExactlyOnceWith({ kind: 'warning', message: expect.stringContaining('не совпадают') })
})

it('возобновляет пустой слот после сброса и сохраняет в его поколении', async () => {
  const { connect, access } = setup()
  const notify = vi.fn()
  const checkpoints = createCheckpoints(world.seed, notify)
  const loading = checkpoints.load(false)
  await connect()
  const read = await access(0)
  read.metadataRead.succeed({ generation: 3 })
  read.read.succeed()
  read.tx.complete()
  expect(await loading).toBeUndefined()
  expect(notify).not.toHaveBeenCalled()

  const saving = checkpoints.save(stateAt(1))
  const write = await access(1)
  write.metadataRead.succeed({ generation: 3 })
  write.tx.complete()
  await saving
  expect(write.metadata.put).toHaveBeenCalledWith({ generation: 3, tick: 1, carryMicros: 0 }, world.seed)
  expect(notify).toHaveBeenCalledExactlyOnceWith({ kind: 'saved', tick: 1 })
  checkpoints.close()
})

it('при исчерпании квоты сообщает один раз и разрешает запись в новой партии', async () => {
  const { db, connect, access } = setup()
  const notify = vi.fn()
  const previous = createCheckpoints(world.seed, notify)
  const saving = previous.save(stateAt(1))
  await connect()
  const write = await access(0)
  write.metadataRead.succeed()
  write.read.succeed()
  write.tx.error = new DOMException('quota', 'QuotaExceededError')
  write.tx.abort()
  await saving
  await previous.save(stateAt(2))
  expect(notify).toHaveBeenCalledExactlyOnceWith({ kind: 'warning', message: expect.stringContaining('места') })
  expect(db.transaction).toHaveBeenCalledTimes(1)

  const current = createCheckpoints(world.seed, notify)
  const loading = current.load(true)
  await connect(1)
  const clear = await access(1)
  clear.metadataRead.succeed()
  clear.tx.complete()
  await loading
  const savingAgain = current.save(stateAt(1))
  const retry = await access(2)
  retry.metadataRead.succeed({ generation: 1 })
  retry.tx.complete()
  await savingAgain
  expect(notify).toHaveBeenLastCalledWith({ kind: 'saved', tick: 1 })
  current.close()
})

it('при blocked сразу продолжает без сохранений и закрывает опоздавшее подключение', async () => {
  const { db, open, opening } = setup()
  const notify = vi.fn()
  const checkpoints = createCheckpoints(world.seed, notify)
  const loading = checkpoints.load(false)
  const blocked = await opening()
  blocked.onblocked?.()
  expect(await loading).toBeUndefined()
  await checkpoints.save(stateAt(1))
  expect(notify).toHaveBeenCalledExactlyOnceWith({ kind: 'warning', message: expect.stringContaining('заблокировано') })
  blocked.succeed(db)
  expect(db.close).toHaveBeenCalledOnce()
  expect(db.transaction).not.toHaveBeenCalled()
  expect(open).toHaveBeenCalledOnce()
})

it('при закрытии отменяет активную транзакцию и не отправляет статус старой партии', async () => {
  const { connect, access } = setup()
  const notify = vi.fn()
  const checkpoints = createCheckpoints(world.seed, notify)
  const loading = checkpoints.load(false)
  await connect()
  const read = await access(0)
  read.metadataRead.succeed()
  read.read.succeed()
  checkpoints.close()
  expect(await loading).toBeUndefined()
  expect(notify).not.toHaveBeenCalled()
  expect(read.tx.abort).toHaveBeenCalledOnce()
})

it('ограничивает время ожидания подключения и фиксации транзакции', async () => {
  const { connect, access } = setup()
  vi.useFakeTimers()
  const notify = vi.fn()
  const current = createCheckpoints('other', notify)
  const stalled = current.load(false)
  await vi.advanceTimersByTimeAsync(5_000)
  expect(await stalled).toBeUndefined()
  expect(notify).toHaveBeenCalledExactlyOnceWith({ kind: 'warning', message: expect.stringContaining('вовремя') })

  const next = createCheckpoints(world.seed, notify)
  const loading = next.load(false)
  await connect(1)
  const read = await access(0)
  read.metadataRead.succeed()
  read.read.succeed()
  await vi.advanceTimersByTimeAsync(5_000)
  expect(await loading).toBeUndefined()
  expect(read.tx.abort).toHaveBeenCalledOnce()
  expect(notify).toHaveBeenCalledTimes(2)
  expect(notify).toHaveBeenLastCalledWith({ kind: 'warning', message: expect.stringContaining('не ответило') })
})

it('без IndexedDB выдаёт предупреждение один раз и продолжает игру', async () => {
  vi.stubGlobal('indexedDB', undefined)
  const notify = vi.fn()
  const checkpoints = createCheckpoints(world.seed, notify)
  expect(await checkpoints.load(false)).toBeUndefined()
  await checkpoints.save(stateAt(1))
  expect(notify).toHaveBeenCalledExactlyOnceWith({ kind: 'warning', message: expect.stringContaining('недоступны') })
})
