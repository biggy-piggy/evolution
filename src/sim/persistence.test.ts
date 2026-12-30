import { expect, it, vi } from 'vitest'
import { advance, newGame, type SimState } from './engine'
import { createPersistentRuntime } from './persistence'
import type { Command, Reply } from './protocol'
import type { RuntimeCheckpoint } from './runtime'

function setup(initial?: SimState, carryMicros = 0) {
  const replies: Reply[] = []
  const load = vi.fn(async (_fresh: boolean) => initial ? { state: initial, carryMicros } : undefined)
  const save = vi.fn(async (_state: SimState, _carryMicros: number, _pauseId?: number) => {})
  const close = vi.fn()
  const open = vi.fn(() => ({ load, save, close }))
  let time = 0
  const app = createPersistentRuntime(r => replies.push(r), open, () => time)
  const start = (sessionId = 1, fresh = false, stock: 80 | null = null) =>
    app.command({ type: 'start', seed: 'eyra', sessionId, fresh, stock, paused: true, hidden: false, speed: 1 })
  const send = (ms: number, cmd: Command) => { time = ms; return app.command(cmd) }
  const update = (ms: number) => { time = ms; app.update() }
  return { start, send, update, replies, load, save, close, open }
}

it('после паузы и перезагрузки до финиша остаётся ровно половина шага', async () => {
  const app = setup(advance(newGame('9'), 17998))
  await app.start()
  await app.send(0, { sessionId: 1, type: 'resume' })
  app.update(100)
  await app.send(150, { sessionId: 1, type: 'pause' })
  const [part, carry] = app.save.mock.calls[0]
  expect([part.tick, carry]).toEqual([17999, 50_000])
  const next = setup(part, carry)
  await next.start()
  await next.send(2000, { sessionId: 1, type: 'resume' })
  next.update(2049)
  expect(next.save).not.toHaveBeenCalled()
  next.update(2050)
  expect(next.save.mock.calls.map(([state, remainder]) => [state.tick, remainder])).toEqual([[18000, 0]])
})

it('пишет выросший остаток при паузе в том же шаге и сохраняет его в игровых микросекундах', async () => {
  const app = setup()
  await app.start()
  await app.send(0, { sessionId: 1, type: 'speed', speed: 4 })
  await app.send(0, { sessionId: 1, type: 'resume' })
  await app.send(5, { sessionId: 1, type: 'pause' })
  await app.send(50, { sessionId: 1, type: 'resume' })
  await app.send(60, { sessionId: 1, type: 'pause' })
  expect(app.save.mock.calls.map(([state, remainder]) => [state.tick, remainder])).toEqual([[0, 20_000], [0, 60_000]])
})

it('передаёт идентификатор паузы даже сразу после периодической записи того же шага', async () => {
  const app = setup()
  await app.start()
  await app.send(0, { sessionId: 1, type: 'resume' })
  app.update(30_000)
  await app.send(30_000, { sessionId: 1, type: 'pause', pauseId: 1 })
  await app.send(30_100, { sessionId: 1, type: 'resume' })
  await app.send(30_150, { sessionId: 1, type: 'pause', pauseId: 2 })
  expect(app.save.mock.calls.map(([state, carry, id]) => [state.tick, carry, id]))
    .toEqual([[300, 0, undefined], [300, 0, 1], [300, 50_000, 2]])
})

it('пишет полный мир на границе эпохи, периодически, при паузе и скрытии после учёта времени', async () => {
  const initial = advance(newGame('eyra'), 2999)
  const { start, send, update, replies, save } = setup(initial)
  await start()
  expect(replies[0]).toMatchObject({ type: 'ready', snapshot: { tick: 2999 } })
  expect(replies[0].type === 'ready' && replies[0].map).toBe(initial.geography)
  await send(0, { sessionId: 1, type: 'resume' })
  update(200)
  update(30_200)
  await send(30_350, { sessionId: 1, type: 'pause' })
  update(31_000)
  await send(31_000, { sessionId: 1, type: 'resume' })
  await send(31_100, { sessionId: 1, type: 'visibility', hidden: true })
  update(32_000)
  expect(save.mock.calls.map(([state]) => state.tick)).toEqual([3001, 3301, 3302, 3303])
  expect(save.mock.calls.at(-1)?.[0].rngState).toBe(advance(initial, 304).rngState)
})

it('отправляет единственный финиш только после завершения последней транзакции', async () => {
  const { start, send, update, replies, save } = setup(advance(newGame('eyra'), 17999))
  let complete!: () => void
  save.mockReturnValueOnce(new Promise<void>(resolve => { complete = resolve }))
  await start()
  await send(0, { sessionId: 1, type: 'resume' })
  update(200)
  update(300)
  expect(save.mock.calls.map(([state]) => state.tick)).toEqual([18000])
  expect(replies.at(-1)?.type).toBe('ready')
  complete()
  await vi.waitFor(() => expect(replies.at(-1)?.type).toBe('finished'))
  expect(replies).toHaveLength(2)
})

it('игнорирует запоздалое чтение и сохраняет скрытие при загрузке новой сессии', async () => {
  const { start, send, update, replies, load } = setup()
  let finish!: (point: RuntimeCheckpoint) => void
  load.mockReturnValueOnce(new Promise<RuntimeCheckpoint>(resolve => { finish = resolve }))
  const old = start()
  const next = start(2, true)
  await send(0, { sessionId: 2, type: 'visibility', hidden: true })
  await next
  finish({ state: newGame('eyra'), carryMicros: 0 })
  await old
  await send(0, { sessionId: 2, type: 'resume' })
  update(1000)
  expect(load).toHaveBeenLastCalledWith(true)
  expect(replies).toHaveLength(1)
  expect(replies[0]).toMatchObject({ type: 'ready', sessionId: 2, snapshot: { tick: 0 } })
})

it('оставляет демонстрацию без чтения и записи IndexedDB', async () => {
  const { start, send, update, replies, open } = setup()
  await start(1, false, 80)
  await send(0, { sessionId: 1, type: 'resume' })
  update(400_000)
  expect(open).not.toHaveBeenCalled()
  expect(replies.at(-1)?.type).toBe('finished')
})
