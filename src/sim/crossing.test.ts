import { expect, it } from 'vitest'
import { crossingBanks, eyra } from '../../tests/fixtures/eyra'
import type { TribeId } from '../world/types'
import { advance, newGame } from './engine'
import type { SimState } from './engine'
import { createRuntime } from './runtime'
import type { Reply } from './protocol'
import { createGame } from './crossing'

const group = (state: SimState, id: TribeId) => state.communities.find(community => community.tribeId === id)!

it('разветвляет результат обмена по одному начальному отличию — запасу Нэя', () => {
  const rich = eyra(80)
  const poor = eyra(10)
  expect(rich.tick).toBe(7200)
  expect({ ...poor, communities: poor.communities.map(c => c.tribeId === 'neya' ? { ...c, food: 80 } : c) }).toEqual(rich)
  const first = advance(rich, 3600)
  const other = advance(poor, 3600)
  expect(first.events.map(e => e.kind)).toEqual(expect.arrayContaining(['exchange', 'rescue']))
  expect(other.events.map(e => e.kind)).toEqual(expect.arrayContaining(['refusal', 'detour']))
  expect(other.events.map(e => e.kind)).not.toContain('rescue')
  expect(other.events.map(e => e.kind)).not.toContain('exchange')
  expect(group(other, 'aru').cellId).toBe(other.map.starts.find(camp => camp.tribeId === 'siv')?.cellId)
  for (const [result, kind, title] of [
    [first, 'rescue', 'Нэя спасли Ару'],
    [other, 'detour', 'Ару добрались до Сив'],
  ] as const) {
    const outcome = result.events.find(event => event.kind === kind)!
    expect(result.events.at(-1)).toMatchObject({
      kind: 'finished', title, causeIds: [outcome.id], cellId: group(result, 'aru').cellId,
    })
  }
  expect(other.events.at(-1)?.reason)
    .toBe('После отказа соседей Ару добрались до стоянки Сив по суше. Там они нашли воду и пищу.')
  const rescue = first.events.find(e => e.kind === 'rescue')!
  const prior = first.events.filter(e => rescue.causeIds.includes(e.id))
  expect(prior.map(e => e.kind)).toEqual(expect.arrayContaining(['exchange', 'flood']))
  expect(prior.every(e => e.tick < rescue.tick)).toBe(true)
  expect(first.events.find(e => e.kind === 'lights')!.tick).toBeLessThan(rescue.tick)
  expect(group(first, 'aru')).toMatchObject({ cellId: crossingBanks[1], boats: false })
  expect(group(first, 'neya')).toMatchObject({ cellId: crossingBanks[1], boats: false })
})

it('объясняет разворот Ару прогнозом, пока тропа ещё сухая', () => {
  const initial = eyra(80)
  const state = advance(initial, 9995 - initial.tick)
  const opened = state.events.find(event => event.kind === 'crossing')!
  const aru = group(state, 'aru')
  expect(state.map.cells[aru.nextCellId!].height).toBeGreaterThan(state.seaLevel)
  expect(state.events.some(event => event.kind === 'flood')).toBe(false)
  const reason = 'Уровень воды скоро поднимется. Ару поворачивают к сухому берегу, пока тропа открыта.'
  expect(state.events.at(-1)).toMatchObject({
    kind: 'retreat', tick: 9995, title: 'Ару отступают', reason, causeIds: [opened.id],
  })
  expect(aru.reason).toBe(reason)
})

it('обновляет карточки у переправы при прибытии на берег и затоплении седловины', () => {
  const initial = eyra(80)
  const arrived = advance(initial, 10008 - initial.tick)
  const retreat = arrived.events.find(event => event.kind === 'retreat')!
  expect(group(arrived, 'aru')).toMatchObject({
    cellId: crossingBanks[0], nextCellId: null,
    goal: 'Переждать на берегу',
    reason: 'Ару вернулись на сухой берег. Вода скоро поднимется.',
  })
  expect(group(arrived, 'neya')).toMatchObject({
    goal: 'Подготовить лодки',
    reason: 'Вода скоро поднимется. Нэя идут к причалу, чтобы помочь соседям.',
  })

  // The saddle closes before the water rises all the way to its 17:00 peak.
  const closed = advance(arrived, 10042 - arrived.tick)
  const flooded = advance(closed, 10200 - closed.tick)
  expect(closed.events.some(event => event.kind === 'flood')).toBe(false)
  for (const state of [closed, flooded]) {
    expect(group(state, 'aru')).toMatchObject({
      goal: 'Ждать лодки', reason: 'Вода затопила перешеек. Ару ждут лодки на сухом берегу.',
    })
    expect(group(state, 'neya')).toMatchObject({
      goal: 'Идти к причалу', reason: 'Перешеек под водой. Нэя идут к причалу за лодками.',
    })
    expect(state.events.find(event => event.kind === 'retreat')).toEqual(retreat)
  }
})

it('открывает тропу постепенно за 15 секунд на 2× и закрывает до 17:00', () => {
  const initial = eyra(80)
  expect(initial.seaLevel).toBe(0)
  expect(advance(initial, 150).seaLevel).toBeCloseTo(-0.010)
  expect(advance(initial, 300).seaLevel).toBeCloseTo(-0.020)
  expect(advance(initial, 300).events.find(event => event.kind === 'crossing')?.tick).toBe(7500)
  const dry = advance(initial, 300)
  const path = group(dry, 'aru').route
  expect(path).toHaveLength(32)
  expect(path.slice(path.indexOf(crossingBanks[0]), path.indexOf(crossingBanks[1]) + 1))
    .toEqual([4970, 1256, 8649, 2191, 8652, 563, 8661, 2195])
  expect(advance(initial, 2850).seaLevel).toBeGreaterThan(-0.02)
  expect(advance(initial, 3000).seaLevel).toBe(0)
  expect(advance(initial, 3000).events.find(event => event.kind === 'flood')?.tick).toBe(10200)
  expect(advance(initial, 4000).tick).toBe(10800)
})

it.each([80, 10])('сохраняет три независимых маршрута и может пройти каждый шаг безопасно (%i)', stock => {
  let state = eyra(stock)
  const initialState = state
  const initial = JSON.stringify(state.communities)
  const origins = new Map(state.communities.map(c => [c.tribeId, c.cellId]))
  const moved = new Set<TribeId>()
  let boatOnWater = false
  let turnedBack = false
  while (state.tick < state.endTick) {
    const next = advance(state, 1)
    for (const c of next.communities) {
      expect(c.food).toBeGreaterThanOrEqual(0)
      expect(c.population).toBeGreaterThan(0)
      const last = group(state, c.tribeId)
      const point = ({ cellId, nextCellId, progress }: typeof c) =>
        next.map.cells[cellId].direction.map((origin, axis) => {
          const target = nextCellId === null ? origin : next.map.cells[nextCellId].direction[axis]
          return origin + (target - origin) * progress
        })
      const before = point(last)
      expect(Math.hypot(...point(c).map((value, axis) => value - before[axis]))).toBeLessThan(0.006)
      if (c.cellId !== last.cellId) expect(next.map.cells[last.cellId].neighbors).toContain(c.cellId)
      if (c.cellId !== origins.get(c.tribeId)) moved.add(c.tribeId)
      const water = [c.cellId, ...(c.nextCellId === null ? [] : [c.nextCellId])]
        .some(id => next.map.cells[id].height <= next.seaLevel)
      if (water) {
        expect(c.boats).toBe(true)
        boatOnWater = true
      }
      if (c.nextCellId !== null) {
        expect(next.map.cells[c.cellId].neighbors).toContain(c.nextCellId)
        expect(c.progress).toBeGreaterThanOrEqual(0)
        expect(c.progress).toBeLessThan(1)
      }
    }
    const before = group(state, 'aru')
    const after = group(next, 'aru')
    if (before.cellId === after.cellId && before.nextCellId !== null
      && before.nextCellId === after.nextCellId && before.progress > after.progress && !after.boats) turnedBack = true
    state = next
  }

  for (const id of ['toro', 'kai', 'siv'] as const) expect(moved.has(id)).toBe(true)
  expect(boatOnWater).toBe(stock === 80)
  if (stock === 80) {
    expect(state.events.some(e => e.kind === 'flood' && e.cellId === crossingBanks[0])).toBe(true)
    expect(turnedBack).toBe(true)
    const lights = state.events.find(event => event.kind === 'lights')!
    expect(group(advance(initialState, lights.tick - initialState.tick), 'aru').cellId).toBe(crossingBanks[0])
    expect(group(state, 'aru').food).toBeGreaterThan(0)
  }
  expect(new Set(state.events.map(e => e.id)).size).toBe(state.events.length)
  expect(new Set(state.events.map(e => e.kind)).size).toBe(state.events.length)
  expect(JSON.stringify(initialState.communities)).toBe(initial)
  expect(state).toEqual(advance(initialState, 3600))
  expect(state.rngState).not.toBe(initialState.rngState)
})

it.each(['eyra', 'случайный мир'])('ведёт все общины обычного мира до 30:00 (%s)', seed => {
  const initial = newGame(seed)
  const result = advance(initial, 20000)
  expect(result.tick).toBe(18000)
  expect(initial.tick).toBe(0)
  expect(result.communities.map(c => c.tribeId)).toEqual(initial.map.starts.map(c => c.tribeId))
  expect(result.communities.every(c => c.population > 0)).toBe(true)
  expect(advance(result, 10)).toBe(result)
})

it('отдаёт карту контрольной сцены один раз и завершает сцену ровно через три активные минуты', () => {
  const replies: Reply[] = []
  const runtime = createRuntime(createGame, reply => replies.push(reply))
  runtime.command({ type: 'start', sessionId: 1, seed: 'eyra', stock: 80, speed: 2, paused: true, hidden: false }, 0)
  runtime.update(20_000)
  expect(replies).toHaveLength(1)
  expect(replies[0]).toMatchObject({ type: 'ready', snapshot: { tick: 7200 } })
  runtime.command({ type: 'resume', sessionId: 1 }, 20_000)
  runtime.update(35_000)
  runtime.update(170_000)
  runtime.update(200_000)
  runtime.update(250_000)
  expect(replies.slice(1).map(reply => reply.type)).toEqual(['snapshot', 'snapshot', 'finished'])
  expect(replies.slice(1).map(reply => 'snapshot' in reply && reply.snapshot.tick)).toEqual([7500, 10200, 10800])
  expect(replies.filter(reply => 'map' in reply)).toHaveLength(1)
})

it.each([80, 10, null])('сборщики продолжают ходить из дома в середине и конце партии (%s)', stock => {
  const initial = stock === null ? newGame('регулярный сбор', { legacy: true }) : eyra(stock)
  const observed = stock === null
    ? initial.communities.map(c => c.tribeId)
    : ['toro', 'kai', 'siv'] as const
  const duration = initial.endTick - initial.tick
  for (const offset of [Math.floor(duration / 2), duration - 650]) {
    const windows = new Map(observed.map(id => [id, { left: false, returned: false, stocked: false }]))
    let state = advance(initial, offset)
    for (let i = 0; i < 650; i++) {
      const after = advance(state, 1)
      for (const id of observed) {
        const c = group(after, id)
        const before = group(state, id)
        const home = initial.map.starts.find(camp => camp.tribeId === id)!.cellId
        const seen = windows.get(id)!
        if (c.cellId !== home) seen.left = true
        if (seen.left && c.cellId === home) seen.returned = true
        if (c.cellId !== home && c.food > before.food) seen.stocked = true
        expect(c.trail.length).toBeLessThanOrEqual(96)
      }
      state = after
    }
    for (const seen of windows.values()) expect(seen).toEqual({ left: true, returned: true, stocked: true })
  }
})
