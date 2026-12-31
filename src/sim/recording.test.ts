import { deepStrictEqual } from 'node:assert'
import { expect, it } from 'vitest'
import { decodeCheckpoint, encode } from '../save/snapshot'
import { createGame } from './crossing'
import { advance, snapshotOf } from './engine'
import type { RuntimeReply } from './protocol'
import { createRuntime } from './runtime'
import { Replay } from './recording'

it.each([null, 80, 10] as const)('возвращает точные промежуточные кадры больших пакетов, вариант %s', stock => {
  const start = createGame({ seed: '9', stock })
  const packets: RuntimeReply[] = []
  const runtime = createRuntime(() => start, packet => packets.push(structuredClone(packet)))
  runtime.command({ type: 'start', sessionId: 1, seed: '9', stock, speed: 4, paused: false, hidden: false }, 0)
  runtime.update(1350)
  runtime.update(450_000)
  expect(packets[1]).toHaveProperty('recording.length', 54)
  const end = runtime.current()!.state
  expect(end.tick).toBe(start.endTick)
  const live = snapshotOf(end)
  const replay = new Replay()
  for (const packet of packets) {
    if (packet.type === 'error') throw Error(packet.message)
    replay.append(packet.recording!)
  }

  let state = start
  const checkpoints = stock ? [7200, 7500, 8492, 10200, 10458, 10799]
    : [0, 53, 55, 6019, 7500, 11357, 17399, 17400, 17401, 17700, 17999]
  const earlier = checkpoints.map(tick => {
    state = advance(state, tick - state.tick)
    return snapshotOf(state)
  })
  for (const view of earlier.reverse()) {
    deepStrictEqual(replay.at(view.tick, live), view)
  }
  expect(runtime.current()!.state).toBe(end)
  expect(replay.at(end.tick, live)).toBe(live)
}, 30_000)

it('сохраняет запись до границы снимка и продолжает её после загрузки без пропуска шагов', () => {
  const start = { type: 'start', seed: 'eyra', stock: null, speed: 1, paused: false, hidden: false, sessionId: 1 } as const
  const runtime = createRuntime(createGame, () => {})
  runtime.command(start, 0)
  runtime.update(13_255)
  const point = runtime.current()!
  const saved = encode(point.state, point.carryMicros, runtime.recording())
  runtime.update(14_000)
  const restored = decodeCheckpoint(structuredClone(saved))
  expect(restored.recording?.length).toBe(133)
  expect(restored.carryMicros).toBe(55000)
  const replay = new Replay()
  const next = createRuntime(() => { throw Error('не должно быть нового старта') }, reply => {
    if (reply.type === 'error') throw Error(reply.message)
    replay.append(reply.recording!)
  })
  next.command(start, 1000, restored)
  next.update(1745)
  const live = snapshotOf(next.current()!.state)
  deepStrictEqual(live, snapshotOf(runtime.current()!.state))
  for (const tick of [0, 127, 132, 133, 139]) {
    deepStrictEqual(replay.at(tick, live), snapshotOf(advance(createGame(start), tick)))
  }
  const bad = structuredClone(saved)
  bad.recording![1].values[0] = NaN
  expect(() => decodeCheckpoint(bad)).toThrow(/запис/)
  const incomplete = structuredClone(saved)
  Reflect.deleteProperty(incomplete.recording!, 7)
  expect(() => decodeCheckpoint(incomplete)).toThrow(/запис/)
})

it('для старого сохранения показывает только доступные кадры и события до выбранного момента', () => {
  const start = createGame({ seed: '9', stock: null })
  const end = advance(start, 17401)
  const live = snapshotOf(end)
  const replay = new Replay()
  expect(replay.at(17399, live).automation?.uprising).not.toBe(true)
  expect(replay.at(17399, live).events.some(e => e.tick >= 17400)).toBe(false)
  expect(replay.at(17400, live).automation?.uprising).toBe(true)
  expect(replay.at(0, live).communities).toEqual(snapshotOf(start).communities)
})
