import { expect, test } from 'vitest'
import { eyra } from '../../tests/fixtures/eyra'
import type { Cell, WorldMap } from '../world/types'
import { advance, initializeGame, newGame } from './engine'
import type { SimState } from './engine'
import { chronicle } from './events'
import { evolve, foundSocieties } from './evolution'
import { foundSociety } from './population'
import type { Belief, ClimateView, Connection, Crisis } from './protocol'
import { offersShelter, updateSocieties, welcomes } from './society'
import { connect, type Cargo } from './societyTrade'
import { live } from './societyTravel'

const mild: ClimateView = { temperature: 18, rain: 0.6, snow: 0, ice: 0, rivers: [], regions: [] }

function village(): SimState {
  const cells: Cell[] = [0.03, 0.025, 0.045].map((height, id) => ({
    id, height, direction: [id * 0.03, 0, 1], moisture: 0.65,
    neighbors: [[1], [0, 2], [1]][id], downstream: null,
    biome: 'grass', freshWater: true, food: id === 2 ? 0.9 : 0.5,
  }))
  const map: WorldMap = {
    seaLevel: 0, cells, faces: [], starts: [{ tribeId: 'aru', cellId: 0 }, { tribeId: 'neya', cellId: 1 }],
    seed: 'fixture', generatorVersion: 1, usedFallback: false,
  }
  const game = initializeGame(map)
  return { ...game, weather: mild, communities: foundSocieties(map, mild, game.communities) }
}

const tradition: Belief = {
  sourceEventId: 'older-rescue', cellId: 1, foundedAt: 100,
  name: 'Хранители переправы', hospitality: true, reason: 'Лодки спасли путников.',
  practice: 'Зажигать огни и давать приют.',
}

test('избыток пищи позволяет помочь по обычаю или после заслуженного доверия', () => {
  expect(offersShelter(20, 0, false)).toBe(false)
  expect(offersShelter(20, 0, true)).toBe(true)
  expect(offersShelter(20, 1, false)).toBe(true)
  expect(offersShelter(0, 1, true)).toBe(false)
})

function floodAt(state: SimState, tick: number, food = 8) {
  const log = chronicle(tick, state.events)
  const event = log.occur({
    kind: 'crisis-flood', participants: ['aru'], cellId: 0, title: 'Паводок', reason: 'Люди ушли от воды.',
  })
  const crisis: Crisis = {
    eventId: event.id, kind: 'flood', phase: 'impact', tribeId: 'aru',
    startedAt: tick, until: tick + 60, cellId: 0, cells: [0], refuge: 1, evacuated: 6,
  }
  const [guest, ...neighbors] = state.communities
  const next = {
    ...state, tick, crises: [crisis],
    communities: [{ ...guest, cellId: 1, food, mood: 'Тревога', task: 'refuge' as const }, ...neighbors],
  }
  const communities = updateSocieties(state, next, log)
  return { ...next, communities, events: log.events }
}

test('при тех же запасах обычай меняет решение в кризисе, а доверие переживает смену поколений', () => {
  const state = village()
  const [guest, neutral] = state.communities
  const host = { ...neutral, memory: { relations: [], beliefs: [tradition] } }
  const withBelief = { ...state, communities: [guest, host] }
  const refused = floodAt(state, 500)
  const helped = floodAt(withBelief, 500)
  expect(refused.communities.map(group => group.food)).toEqual([8, neutral.food])
  expect(helped.communities[0].food).toBeGreaterThan(8)
  expect(helped.communities.reduce((sum, group) => sum + group.food, 0)).toBeCloseTo(8 + host.food)
  const aid = helped.events.find(event => event.kind === 'shelter')!
  expect(aid.causeIds).toContain(helped.crises[0].eventId)
  expect(helped.communities[0].memory?.relations).toContainEqual(expect.objectContaining({
    tribeId: host.tribeId, sourceEventId: aid.id, trust: 1,
  }))
  const repeated = updateSocieties(helped, { ...helped, tick: 501 }, chronicle(501, helped.events))
  expect(repeated.map(group => group.food)).toEqual(helped.communities.map(group => group.food))

  const log = chronicle(1000, helped.events)
  const quiet = { ...helped, tick: 1000, crises: [] }
  const recovered = updateSocieties(helped, quiet, log)
  expect(recovered[0].mood).toBe('Спокойствие')
  expect(recovered[0].memory?.relations).toEqual(helped.communities[0].memory?.relations)
  const later = { ...quiet, events: log.events, communities: [
    { ...recovered[0], cellId: 0, food: 42, task: 'camp' as const, society: { ...guest.society!, generation: 4 } },
    { ...recovered[1], cellId: 1, food: 8, task: 'refuge' as const, society: { ...host.society!, generation: 4 } },
  ] }
  const nextLog = chronicle(1500, later.events)
  const laterEvent = nextLog.occur({
    kind: 'crisis-fire', participants: ['neya'], cellId: 1, title: 'Пожар', reason: 'Люди ушли от огня.',
  })
  const next = { ...later, tick: 1500, crises: [{
    ...helped.crises[0], kind: 'fire' as const, eventId: laterEvent.id, tribeId: 'neya' as const,
    cellId: 1, cells: [1], refuge: 0, startedAt: 1500, until: 1560,
  }], communities: [later.communities[0], { ...later.communities[1], cellId: 0 }] }
  const helpedAgain = updateSocieties(later, next, nextLog)
  expect(later.communities[0].memory?.beliefs).toEqual([])
  expect(helpedAgain[1].food).toBeGreaterThan(8)
  expect(nextLog.events.at(-1)?.causeIds).toEqual([laterEvent.id, aid.id])
})

test('advance на втором кризисе сравнивает отказ и помощь по обычаю при одинаковых запасах', () => {
  const opening = village()
  const origin = chronicle(100, [])
  const first = origin.occur({
    kind: 'flood', participants: ['aru'], cellId: 2, title: 'Первый паводок',
    reason: 'Лодки помогли путникам покинуть затопленные угодья.',
  })
  const recovered = advance({
    ...opening, geography: opening.map, tick: first.tick, events: origin.events,
    crises: [{ kind: 'flood', eventId: first.id, tribeId: 'aru', cellId: 2, cells: [2],
      phase: 'recovery', startedAt: first.tick, until: first.tick + 1 }],
  }, 1)
  expect(recovered.crises).toMatchObject([{ eventId: first.id, phase: 'trace' }])

  // Both branches start at the same refuge after the second disaster.
  const log = chronicle(recovered.tick, recovered.events)
  const second = log.occur({
    kind: 'earthquake', participants: ['aru'], cellId: 0, title: 'Землетрясение',
    reason: 'Семьи ушли в соседнее поселение.',
  })
  const [guest, host] = recovered.communities
  const checkpoint: SimState = {
    ...recovered, events: log.events,
    crises: [...recovered.crises!, {
      kind: 'earthquake', eventId: second.id, tribeId: 'aru', cellId: 0, cells: [0], refuge: 1,
      phase: 'impact', startedAt: recovered.tick, until: recovered.tick + 60,
    }],
    communities: [
      { ...guest, cellId: 1, food: 18, task: 'refuge', mood: 'Тревога' },
      { ...host, food: 42, memory: { relations: [], beliefs: [] } },
    ],
  }
  const decision = (beliefs: readonly Belief[]) => advance({
    ...checkpoint, communities: [checkpoint.communities[0], {
      ...checkpoint.communities[1], memory: { relations: [], beliefs },
    }],
  }, 1)
  const refused = decision([])
  const helped = decision([{ ...tradition, sourceEventId: first.id, foundedAt: first.tick, reason: first.reason }])
  const refusal = refused.events.slice(checkpoint.events.length)
  const relief = helped.events.slice(checkpoint.events.length)
  expect(refusal).toContainEqual(expect.objectContaining({
    kind: 'shelter-refusal', participants: ['aru', 'neya'], causeIds: [second.id],
  }))
  expect(refusal.some(event => event.kind === 'shelter' || event.kind === 'rescue')).toBe(false)
  expect(relief.filter(event => event.kind === 'shelter')).toMatchObject([{
    participants: ['aru', 'neya'], causeIds: [second.id, first.id],
  }])
  expect(relief.some(event => event.kind === 'shelter-refusal')).toBe(false)
  expect(refused.communities.map(group => group.population)).toEqual([30, 30])
  expect(helped.communities.map(group => group.population)).toEqual([30, 30])
  expect(helped.communities[0].food).toBeGreaterThan(refused.communities[0].food)
  expect(helped.communities[1].food).toBeLessThan(refused.communities[1].food)
})

test('переселенцы передают предание при объединении и меняют практику в новом доме', () => {
  const state = village()
  const [guest, host] = state.communities
  const migrant = { ...guest, cellId: 1, food: 1, task: 'refuge' as const,
    memory: { beliefs: [tradition], relations: [] } }
  const before = { ...state, communities: [migrant, host] }
  const log = chronicle(31, before.events)
  const moved = evolve(before.communities, [], 123, before.map, mild, 31, 0, log)
  const joined = updateSocieties(before, { ...before, ...moved, tick: 31 }, log)
  expect(joined[1].memory?.beliefs).toContainEqual(tradition)

  const branchLog = chronicle(1000, log.events)
  branchLog.record({
    kind: 'resettled', participants: ['neya'], cellId: 2, title: 'Новый дом', reason: 'Нашли сухую землю.',
  })
  const resettled = { ...joined[1], home: 2, cellId: 2 }
  const current = { ...before, tick: 31, communities: joined, events: log.events }
  const [_, branch] = updateSocieties(current, { ...current, tick: 1000, communities: [joined[0], resettled] }, branchLog)
  const belief = branch.memory?.beliefs[0]
  expect(belief).toMatchObject({ cellId: 1, sourceEventId: tradition.sourceEventId, hospitality: true })
  expect(belief?.practice).not.toBe(tradition.practice)
  expect(joined[1].memory?.beliefs[0]).toEqual(tradition)
})

test('ожидание, страх и надежда меняют момент реального выхода из укрытия или лагеря', () => {
  const state = village()
  const base = foundSociety(state.communities[0], state.map, mild)
  const memory = { beliefs: [], relations: [], moodUntil: 130 }
  const camp = { ...base, home: 0, cellId: 0, development: { ...base.development, forageAt: 10 } }
  const step = (group: typeof camp, tick: number, high = state.map.seaLevel) =>
    live(group, state.map, { ...state.map, seaLevel: high }, mild, tick, () => 0, chronicle(tick, []))

  expect(step(camp, 100).task).toBe('forage')
  expect(step({ ...camp, memory, mood: 'Скорбь' }, 100).task).toBe('camp')
  expect(step({ ...camp, memory, mood: 'Скорбь' }, 130).task).toBe('forage')

  const refuge = { ...camp, cellId: 1, task: 'refuge' as const }
  expect(step(refuge, 100).route).toEqual([])
  expect(step({ ...refuge, memory, mood: 'Надежда' }, 100).route).toEqual([0])

  const lowCamp = { ...camp, home: 1, cellId: 1 }
  expect(step(lowCamp, 100, 0.024).task).toBe('forage')
  expect(step({ ...lowCamp, memory, mood: 'Тревога' }, 100, 0.024).task).toBe('refuge')
})

test('в B успешное спасение оставляет обычай, а отказ при малом запасе сохраняет обход', () => {
  const rich = advance(eyra(80), 3600)
  const poor = advance(eyra(10), 3600)
  const rescue = rich.events.find(event => event.kind === 'rescue')!
  expect(rescue).toBeDefined()
  for (const id of rescue.participants) {
    const group = rich.communities.find(candidate => candidate.tribeId === id)
    expect(group?.memory?.beliefs).toContainEqual(expect.objectContaining({
      name: tradition.name, sourceEventId: rescue.id, cellId: rescue.cellId, hospitality: true,
    }))
  }
  expect(poor.events.some(event => event.kind === 'detour')).toBe(true)
  expect(poor.events.some(event => event.kind === 'rescue')).toBe(false)
  expect(poor.communities.every(group => !group.memory?.beliefs.length)).toBe(true)
})

test('в полной Эйре огни и лодки связаны с затопленной торговой тропой, а у моста живёт обычай', () => {
  const trail = advance(newGame('eyra'), 7500)
  const samePair = (pair: readonly string[]) => pair.length === 2 && pair.includes('aru') && pair.includes('neya')
  const end = advance(trail, 18000 - trail.tick)
  const bridge = end.links?.find(link => samePair([link.from, link.to]))
  const construction = end.events.find(event => event.kind === 'bridge' && samePair(event.participants))!
  const rescue = end.events.find(event => event.kind === 'rescue' && samePair(event.participants))!
  const lights = end.events.find(event => event.kind === 'lights' && samePair(event.participants))!
  expect(bridge?.mode).toBe('bridge')
  expect(rescue?.tick).toBeGreaterThan(trail.tick)
  expect(rescue.tick).toBeLessThan(construction.tick)
  const flood = end.events.find(event => rescue.causeIds.includes(event.id) && event.kind === 'flood')!
  expect(flood).toBeDefined()
  expect(trail.links?.find(link => samePair([link.from, link.to]))?.path).toContain(flood.cellId)
  expect(bridge?.span).toContain(rescue.cellId)
  expect(lights.tick).toBeLessThan(rescue.tick)
  expect(rescue.causeIds).toContain(lights.id)
  expect(end.events.filter(event => rescue.causeIds.includes(event.id)).map(event => event.kind))
    .toContain('land-trade')
  for (const id of rescue.participants) {
    expect(end.communities.find(group => group.tribeId === id)?.memory?.beliefs).toContainEqual(expect.objectContaining({
      name: tradition.name, cellId: rescue.cellId, sourceEventId: rescue.id, foundedAt: rescue.tick, hospitality: true,
    }))
  }
})

test('отряд обходит опасные угодья, разворачивается на ребре и может выйти из опасной клетки', () => {
  const state = village()
  const map = { ...state.map, hazards: new Set([1]) }
  const base = foundSociety(state.communities[0], map, mild)
  const camp = { ...base, development: { ...base.development, forageAt: 0 } }
  const step = (group: typeof camp) => live(group, map, map, mild, 100, () => 0, chronicle(100, []))

  expect(step(camp).route).toEqual([])
  expect(step({ ...camp, nextCellId: 1, route: [1, 2], progress: 0.5 })).toMatchObject({
    cellId: 0, reversing: true, route: [],
  })
  expect(step({ ...camp, cellId: 1, home: 1 })).toMatchObject({ task: 'refuge', nextCellId: 2 })
  const depleted = { ...map, cells: map.cells.map(cell => ({ ...cell, food: cell.id === 1 ? 1 : 0 })) }
  const standing = { ...camp, cellId: 1, home: 1 }
  expect(live(standing, depleted, depleted, mild, 100, () => 0, chronicle(100, [])).nextCellId).not.toBeNull()
  expect(step({ ...camp, cellId: 1, home: 1, nextCellId: 2, route: [2] }).progress).toBeGreaterThan(0)
  expect(step({ ...camp, cellId: 2, home: 1, task: 'refuge' })).toMatchObject({
    home: 1, cellId: 2, nextCellId: null, task: 'refuge',
  })
})

test.each(['trade', 'tide', 'open ferry', 'provisions'] as const)(
  'лодки ждут, пока для помощи есть все условия (%s)', missing => {
    const state = village()
    const floodedMap = { ...state.map, seaLevel: 0.027 }
    const previousMap = missing === 'tide' ? floodedMap : { ...state.map, seaLevel: 0.02 }
    const tick = 100
    const history = chronicle(tick - 10, [])
    history.record({ kind: 'crossing', participants: ['aru', 'neya'], cellId: 1, title: 'Тропа', reason: 'Вода отступила.' })
    if (missing !== 'trade') history.record({
      kind: 'land-trade', participants: ['aru', 'neya'], cellId: 2, title: 'Обмен', reason: 'Караван привёз пищу.',
    })
    const previous = { ...state, geography: previousMap, map: previousMap, tick: tick - 1,
      seaLevel: previousMap.seaLevel, events: history.events }
    const next: SimState = {
      ...previous, tick, map: floodedMap, seaLevel: floodedMap.seaLevel,
      links: [{ from: 'aru', to: 'neya', path: [0, 1, 2], span: [0, 1, 2], mode: 'ferry', trips: 0,
        closed: missing === 'open ferry' }],
      communities: previous.communities.map((group, index) => ({
        ...group, home: index === 0 ? 0 : 2, cellId: index === 0 ? 0 : 2, food: missing === 'provisions' ? 0 : 80,
        trust: [previous.communities[1 - index].tribeId], society: { ...group.society!, skills: ['boats', 'fire'] },
      })),
    }
    const log = chronicle(tick, previous.events)
    updateSocieties(previous, next, log)
    expect(log.events.map(event => event.kind)).not.toContain('lights')
  },
)

test('отказ в убежище вызывает гнев до конца спокойного периода и остаётся в памяти', () => {
  const state = floodAt(village(), 500, 18)
  const refusal = state.events.find(event => event.kind === 'shelter-refusal')!
  const [guest] = state.communities
  expect(guest.mood).toBe('Гнев')
  expect(guest.memory?.relations).toContainEqual(expect.objectContaining({
    tribeId: 'neya', sourceEventId: refusal.id, trust: -1,
  }))
  const expires = guest.memory!.moodUntil!
  const quiet = (tick: number) => updateSocieties(state, { ...state, tick, crises: [] }, chronicle(tick, state.events))[0]
  expect(quiet(expires - 1).mood).toBe('Гнев')
  expect(quiet(expires)).toMatchObject({ mood: 'Спокойствие', memory: { relations: guest.memory!.relations } })
  expect(quiet(expires).memory?.moodReason).toBeUndefined()
})

test.each(['Скорбь', 'Тревога'] as const)('отказ и торговый успех сохраняют действующую реакцию «%s»', mood => {
  const initial = village()
  const [guest, host] = initial.communities
  const state = { ...initial, communities: [{ ...guest, mood, memory: {
    relations: [], beliefs: [], moodUntil: 900, moodReason: 'Община переживает тяжёлый сезон.',
  } }, host] }
  const refused = floodAt(state, 500)
  expect(refused.communities[0].mood).toBe(mood)
  const log = chronicle(501, refused.events)
  log.record({ kind: 'land-trade', participants: ['aru', 'neya'], cellId: 1,
    title: 'Обмен', reason: 'Караван доставил припасы.' })
  const traded = updateSocieties(refused, { ...refused, tick: 501, crises: [] }, log)
  expect(traded[0].mood).toBe(mood)
  expect(traded[1].mood).toBe('Воодушевление')
})

test('помощь даёт спасённым надежду и воодушевляет тех, кто открыл убежище', () => {
  const state = village()
  const [guest, host] = state.communities
  const rescued = floodAt({ ...state, communities: [guest,
    { ...host, memory: { relations: [], beliefs: [tradition] } }] }, 500)
  const event = rescued.events.find(candidate => candidate.kind === 'shelter')!
  const [survivors, rescuers] = rescued.communities
  expect(survivors.mood).toBe('Надежда')
  expect(rescuers.mood).toBe('Воодушевление')
  expect(rescuers.memory?.relations).toContainEqual(expect.objectContaining({ sourceEventId: event.id }))
  const until = rescuers.memory!.moodUntil!
  const [_, calmHost] = updateSocieties(rescued, { ...rescued, tick: until, crises: [] }, chronicle(until, rescued.events))
  expect(calmHost.mood).toBe('Спокойствие')
  expect(calmHost.memory?.moodReason).toBeUndefined()

  const trade = chronicle(501, rescued.events)
  trade.record({ kind: 'land-trade', participants: ['aru', 'neya'], cellId: 1,
    title: 'Обмен', reason: 'Наступила очередь нового каравана.' })
  expect(updateSocieties(rescued, { ...rescued, tick: 501 }, trade)[0].memory?.moodReason).toBe(event.reason)
})

test('после отказа при подтверждении прибытия община всё ещё может получить приют у другого хозяина', () => {
  const state = village()
  const [guest, host] = state.communities
  const visitor = { ...host, tribeId: 'kai' as const }
  const welcoming = { ...host, memory: { relations: [], beliefs: [tradition] } }
  const planned = { tribeId: guest.tribeId, host: visitor.tribeId, site: 1, origin: 0, cause: 'warning' }
  const pending = floodAt({
    ...state, communities: [guest, welcoming, visitor],
    risks: { rain: {}, sheltered: [planned] },
  }, 500, 18)
  expect(pending.events.some(event => event.kind === 'shelter')).toBe(false)
  expect(pending.communities.map(group => group.food)).toEqual([18, host.food, visitor.food])

  const log = chronicle(501, pending.events)
  log.occur({ kind: 'evacuation', participants: ['aru'], cellId: 1,
    title: 'Эвакуация', reason: 'Люди дошли до убежища, но запланированный хозяин их не принял.' })
  const next = {
    ...pending, tick: 501, risks: { rain: {}, sheltered: [{ ...planned, arrived: true }] },
  }
  const [arrived] = updateSocieties(pending, next, log)
  expect(arrived.food).toBeGreaterThan(18)
  expect(log.events.at(-1)).toMatchObject({ kind: 'shelter', participants: ['aru', 'neya'] })
})

test('в полной Эйре обычные доставки вдохновляют, а остановленный рейс вызывает гнев', () => {
  let game = advance(newGame('eyra'), 6000)
  let inspiration: string | undefined
  let anger: string | undefined
  let repeatedVoyages: string | undefined
  while (game.tick < 15000 && (!inspiration || !anger || !repeatedVoyages)) {
    const next = advance(game, 1)
    if (next.events !== game.events) for (const event of next.events.slice(game.events.length)) {
      const remembersMood = (mood: string) => next.communities.some(group => group.mood === mood
        && group.memory?.moodReason === event.reason && event.participants.includes(group.tribeId))
      if (event.kind === 'land-trade' && remembersMood('Воодушевление')) inspiration = event.id
      if (event.kind === 'trade-loss' && remembersMood('Гнев')) anger = event.id
      if (event.kind === 'joint-trade' && remembersMood('Воодушевление')) repeatedVoyages = event.id
    }
    game = next
  }
  expect(inspiration).toBeDefined()
  expect(anger).toBeDefined()
  expect(repeatedVoyages).toBeDefined()
})

test('источник доверия Сив к Торо на Эйре переживает срыв рейса и гнев', () => {
  const end = advance(newGame('eyra'), 10079)
  const loss = end.events.find(event => event.kind === 'trade-loss'
    && event.participants.includes('siv') && event.participants.includes('toro'))!
  expect(loss).toBeDefined()
  const before = advance(newGame('eyra'), loss.tick - 1)
  const after = advance(before, 1)
  const siv = (state: SimState) => state.communities.find(group => group.tribeId === 'siv')!
  const priorRelation = siv(before).memory?.relations.find(relation => relation.tribeId === 'toro')
  expect(priorRelation).toMatchObject({ trust: 1 })
  expect(siv(after)).toMatchObject({ mood: 'Гнев', memory: { moodReason: loss.reason } })
  expect(siv(after).memory?.relations.find(relation => relation.tribeId === 'toro')).toEqual(priorRelation)
  expect(siv(end).memory?.relations.find(relation => relation.tribeId === 'toro')).toEqual(priorRelation)
})

test('источник доверия обновляет реальное изменение, а третий рейс меняет настроение', () => {
  function step(previous: SimState, kind: string, reason: string) {
    const tick = previous.tick + 1
    const log = chronicle(tick, previous.events)
    const event = log.occur({ kind, participants: ['aru', 'neya'], cellId: 1, title: 'Встреча соседей', reason })
    const next = { ...previous, tick, events: log.events }
    return { state: { ...next, communities: updateSocieties(previous, next, log) }, event }
  }

  const first = step(village(), 'land-trade', 'Первый караван доставил пищу.')
  const third = step(first.state, 'joint-trade', 'Завершён третий лодочный рейс.')
  for (const [index, group] of third.state.communities.entries()) {
    expect(group.mood).toBe('Воодушевление')
    expect(group.memory?.moodReason).toBe(third.event.reason)
    expect(group.memory?.relations).toEqual(first.state.communities[index].memory?.relations)
  }
  const closer = step(third.state, 'trade', 'Лодочники впервые взяли припасы для обеих общин.')
  const unchanged = step(closer.state, 'trade', 'Ещё одна поставка пришла вовремя.')
  expect(unchanged.state.communities[0].memory?.relations[0]).toMatchObject({
    trust: 2, sourceEventId: closer.event.id, reason: closer.event.reason,
  })
  const refusal = step(unchanged.state, 'refusal', 'Соседи отказали в припасах.')
  expect(refusal.state.communities[0].memory?.relations[0]).toMatchObject({
    trust: 1, sourceEventId: refusal.event.id, reason: refusal.event.reason,
  })
})

function townsWithCargo({ sameTribe = false, legacy = false } = {}) {
  const opening = village()
  const neighbors = [[4], [4], [5], [5], [0, 1], [2, 3]]
  const cells = neighbors.map((adjacent, id) => ({
    ...opening.map.cells[0], id, height: id < 4 ? 0.03 : -0.01, neighbors: adjacent,
  }))
  const other = sameTribe ? 'aru' : 'neya'
  const starts = [{ tribeId: 'aru', cellId: 0 }, { tribeId: other, cellId: 1 },
    { tribeId: 'aru', cellId: 2 }, { tribeId: other, cellId: 3 }] as const
  const map = { ...opening.map, cells, starts }
  const route: Connection = { from: 'aru', to: other, path: [2, 5, 3], span: [2, 5, 3], mode: 'ferry', trips: 2 }
  const quietRoute: Connection = { ...route, path: [0, 4, 1], span: [0, 4, 1], trips: 7 }
  const tick = 6011
  const firstTrade = chronicle(tick - 10, [])
  firstTrade.record({ kind: 'trade', participants: ['aru', other], cellId: 2,
    title: 'Первый рейс', reason: 'Лодка довезла припасы.' })
  const towns = initializeGame(map).communities
    .filter(group => !legacy || group.home >= 2)
    .map(group => foundSociety(group, map, mild))
    .map(group => ({
      ...group,
      development: {
        ...group.development, ...(!legacy && { tradeKey: `${group.tribeId}:${group.home}` as const }),
        ...(group.home === 2 && { cargo: {
          [legacy ? other : `${other}:3`]: { path: route.path, arrival: tick, seaborne: true,
            sender: other, ...(!legacy && { senderHome: 3 }), food: 3, stone: 2 } satisfies Cargo,
        } }),
        ...(group.home === 0 && { cargo: {
          [other]: { path: quietRoute.path, arrival: tick + 10, seaborne: true,
            sender: 'aru' as const, senderHome: 0, food: 3, stone: 2 },
        } }),
      },
    }))
  const previous: SimState = {
    ...opening, tick: tick - 1, map, geography: map, communities: [...towns],
    links: legacy ? [route] : [quietRoute, route], events: firstTrade.events,
  }
  return { tick, previous, towns, map }
}

test.each([{ sameTribe: false }, { sameTribe: true }, { legacy: true }])(
  'адреса груза выбирают города третьего рейса (%j)', options => {
    const { tick, previous, towns, map } = townsWithCargo(options)
    const log = chronicle(tick, previous.events)
    const links = connect(towns, previous.links!, map, map, tick, log)
    const communities = updateSocieties(previous, { ...previous, tick, links, communities: towns }, log)
    expect(log.events.find(event => event.kind === 'joint-trade')).toMatchObject({
      cellId: 2, tick, trade: { homes: [2, 3], sender: 1 },
    })
    expect(communities.filter(group => group.mood === 'Воодушевление').map(group => group.home)).toEqual([2, 3])
  },
)

test.each([{ sameTribe: false }, { sameTribe: true }, { legacy: true }])(
  'адреса груза выбирают только получателя сорванного рейса (%j)', options => {
    const { tick, previous, towns, map } = townsWithCargo(options)
    const blocked = { ...map, hazards: new Set([5]) }
    const log = chronicle(tick, previous.events)
    const links = connect(towns, previous.links!, blocked, blocked, tick, log)
    const communities = updateSocieties(previous, { ...previous, tick, links, communities: towns }, log)
    const loss = log.events.find(event => event.kind === 'trade-loss')
    expect(loss).toMatchObject({ cellId: 3, tick })
    expect(communities.filter(group => group.mood === 'Гнев').map(group => group.home)).toEqual([2])
    expect(communities.find(group => group.home === 2)?.memory?.moodReason).toBe(loss?.reason)
  },
)

test('адреса груза отделяют сорванную поставку от доставленной тем же городом', () => {
  const { tick, previous, towns, map } = townsWithCargo()
  // The town at 3 supplies both towns of Aru in the same step.
  const path = [0, 4, 3]
  const [quietRoute, blockedRoute] = previous.links!
  const connections = [{ ...quietRoute, path, span: path }, blockedRoute]
  const cells = map.cells.map(cell => cell.id === 4 ? { ...cell, neighbors: [0, 3] }
    : cell.id === 3 ? { ...cell, neighbors: [4, 5] } : cell)
  const blocked = { ...map, cells, hazards: new Set([5]) }
  towns[0] = { ...towns[0], development: { ...towns[0].development, cargo: {
    'neya:3': { path, arrival: tick, seaborne: true, sender: 'neya', senderHome: 3, food: 3, stone: 2 },
  } } }
  const before = { ...previous, communities: [...towns], links: connections }
  const log = chronicle(tick, before.events)
  const links = connect(towns, connections, blocked, blocked, tick, log)
  const communities = updateSocieties(before, { ...before, tick, links, communities: towns }, log)
  expect(links.find(link => link.path === path)?.trips).toBe(8)
  expect(log.events.find(event => event.kind === 'trade-loss')?.cellId).toBe(3)
  expect(communities.filter(group => group.mood === 'Гнев').map(group => group.home)).toEqual([2])
})

test('явные адреса торгового события дают доверие Нэя-3, а не Нэя-2', () => {
  const { tick, previous, towns, map } = townsWithCargo()
  const path = [0, 4, 3]
  const link: Connection = { from: 'aru', to: 'neya', path, span: path, mode: 'ferry', trips: 1 }
  const sender = towns[3]
  const quiet = { ...sender, home: 2, cellId: 2, development: { ...sender.development, tradeKey: 'neya:2' as const } }
  const receiver = { ...towns[0], development: { ...towns[0].development, cargo: {
    'neya:3': { path, arrival: tick, seaborne: true, sender: 'neya', senderHome: 3, food: 3, stone: 2 } satisfies Cargo,
  } } }
  const before = { ...previous, communities: [receiver, quiet, sender], links: [link], events: [] }
  const current = [...before.communities]
  const log = chronicle(tick, before.events)
  const links = connect(current, before.links, map, map, tick, log)
  const [aru, neya2, neya3] = updateSocieties(before, { ...before, tick, links, communities: current }, log)
  const delivery = log.events.find(event => event.kind === 'trade')!
  expect(delivery.trade).toEqual({ homes: [0, 3], sender: 1 })
  expect(neya3).toMatchObject({
    mood: 'Воодушевление', memory: { relations: [{ tribeId: 'aru', trust: 1, sourceEventId: delivery.id }] },
  })
  expect(aru.mood).toBe('Воодушевление')
  expect(neya2.mood).toBe('Спокойствие')
  expect(neya2.memory?.relations ?? []).toEqual([])
})

test('явные адреса торгового события сохраняют гнев после переезда отправителя без ключа', () => {
  const { tick, previous, towns, map } = townsWithCargo({ legacy: true })
  const path = [0, 4, 2]
  const link: Connection = { from: 'aru', to: 'neya', path, span: path, mode: 'ferry', trips: 1 }
  const sender = { ...towns[1], home: 2, cellId: 2 }
  const receiver = { ...towns[0], home: 0, cellId: 0, development: { ...towns[0].development, cargo: {
    neya: { path, arrival: tick + 10, seaborne: true, sender: 'neya', senderHome: 2, food: 3, stone: 2 } satisfies Cargo,
  } } }
  const before = { ...previous, communities: [receiver, sender], links: [link], events: [] }
  const current = [receiver, { ...sender, home: 3, cellId: 3 }]
  const log = chronicle(tick, before.events)
  const links = connect(current, before.links, map, map, tick, log)
  const [aru, neya] = updateSocieties(before, { ...before, tick, links, communities: current }, log)
  const loss = log.events.find(event => event.kind === 'trade-loss')!
  expect(loss.trade).toEqual({ homes: [0, 3], sender: 1 })
  expect(neya.food).toBe(sender.food + 3)
  expect(neya.mood).toBe('Спокойствие')
  expect(aru).toMatchObject({ mood: 'Гнев', memory: { moodReason: loss.reason } })
})

test('явные адреса сохраняют скорбь и надежду у разных городов после переселения', () => {
  const state = village()
  const quiet = { ...state.communities[0], mood: 'Скорбь', memory: {
    relations: [], beliefs: [], moodUntil: 150, moodReason: 'Здесь оплакивают погибших.',
  } }
  const migrant = {
    ...state.communities[0], home: 1, cellId: 1, memory: { relations: [], beliefs: [tradition] },
  }
  const previous = { ...state, tick: 100, communities: [quiet, migrant] }
  const log = chronicle(101, previous.events)
  const move = log.occur({
    kind: 'resettled', participants: ['aru'], cellId: 2, title: 'Новый дом', reason: 'Люди ушли выше по склону.',
  })
  const [remaining, resettled] = updateSocieties(previous, {
    ...previous, tick: 101, communities: [quiet, { ...migrant, home: 2, cellId: 2 }],
  }, log)
  expect(remaining).toEqual(quiet)
  expect(resettled).toMatchObject({ mood: 'Надежда', memory: { moodReason: move.reason } })
  expect(resettled.memory?.beliefs[0].practice).not.toBe(tradition.practice)
})

test('старое событие без адресов распознаёт получателя только при однозначных участниках', () => {
  const state = village()
  const log = chronicle(1, [])
  log.record({ kind: 'trade-loss', participants: ['aru', 'neya'], cellId: 1,
    title: 'Рейс остановлен', reason: 'Припасы вернули отправителю.' })
  const [aru, neya] = state.communities
  const next = { ...state, tick: 1 }
  expect(updateSocieties(state, next, log).map(group => group.mood)).toEqual(['Гнев', 'Спокойствие'])
  const ambiguous = { ...state, communities: [aru, neya, { ...aru, home: 2, cellId: 2 }] }
  expect(updateSocieties(ambiguous, { ...ambiguous, tick: 1 }, log).every(group => group.mood === 'Спокойствие')).toBe(true)
})

function twoNeyaTowns() {
  const opening = village()
  const map = {
    ...opening.map,
    starts: [{ tribeId: 'aru', cellId: 0 }, { tribeId: 'neya', cellId: 3 }, { tribeId: 'neya', cellId: 2 }] as const,
    cells: [...opening.map.cells, { ...opening.map.cells[2], id: 3, neighbors: [] }],
  }
  return { ...opening, geography: map, map, tick: 20,
    communities: foundSocieties(map, mild, initializeGame(map).communities) }
}

test('адреса приюта передают Хранителей при слиянии именно в Нэя-2', () => {
  const state = twoNeyaTowns()
  const [aru, quiet, host] = state.communities
  const guest = { ...aru, cellId: 2, food: 1, task: 'refuge' as const, memory: { beliefs: [tradition], relations: [] } }
  const next = advance({ ...state, communities: [guest, quiet, { ...host, food: 80 }] }, 1)
  const [merged, neya3, neya2] = next.communities
  expect(next.events.find(event => event.kind === 'merge')).toMatchObject({ homes: [0, 2], cellId: 2 })
  expect(merged.population).toBe(0)
  expect(neya2.population).toBe(60)
  expect(neya2.memory?.beliefs).toContainEqual(tradition)
  const stranger = { ...aru, tribeId: 'kai' as const }
  expect(welcomes(neya2, stranger)).toBe(true)
  expect(welcomes(neya3, stranger)).toBe(false)
})

test('адреса приюта связывают огни и помощь с Нэя-2 на другом берегу', () => {
  const opening = twoNeyaTowns()
  const map = { ...opening.map, seaLevel: 0.027 }
  const [aru, neya3, neya2] = opening.communities
  const crew = (group: typeof aru) => ({ ...group, society: { ...group.society!, skills: ['boats', 'fire'] as const } })
  const log = chronicle(10, [])
  log.occur({
    kind: 'crossing', participants: ['aru', 'neya'], homes: [0, 3], cellId: 1,
    title: 'Другой путь', reason: 'Сухая тропа к Нэя-3.',
  })
  const crossing = log.occur({
    kind: 'crossing', participants: ['aru', 'neya'], homes: [0, 2], cellId: 1,
    title: 'Открытый перешеек', reason: 'Люди идут по суше.',
  })
  const wrongLights = log.occur({
    kind: 'lights', participants: ['neya', 'aru'], homes: [3, 0], cellId: 3,
    title: 'Другой причал', reason: 'Огни у Нэя-3.',
  })
  log.occur({
    kind: 'land-trade', participants: ['aru', 'neya'], trade: { homes: [0, 3], sender: 1 }, cellId: 3,
    title: 'Дальняя торговля', reason: 'Припасы пришли из другого города.',
  })
  const trade = log.occur({
    kind: 'land-trade', participants: ['aru', 'neya'], trade: { homes: [0, 2], sender: 1 }, cellId: 0,
    title: 'Торговля через перешеек', reason: 'Припасы пришли из Нэя-2.',
  })
  const next = advance({
    ...opening, geography: map, map: { ...map, seaLevel: 0.02 }, seaLevel: 0.02, events: log.events,
    links: [{ from: 'aru', to: 'neya', mode: 'ferry', path: [0, 1, 2], span: [0, 1, 2], trips: 0 }],
    communities: [crew(aru), neya3, { ...crew(neya2), food: 80, trust: ['aru'] }],
  }, 25)
  const lights = next.events.find(event => event.kind === 'lights' && event.homes?.[0] === 2)!
  const rescue = next.events.find(event => event.kind === 'rescue')!
  expect(lights?.homes).toEqual([2, 0])
  expect(rescue).toMatchObject({ homes: [0, 2], cellId: 2 })
  expect(rescue.causeIds).toContain(lights.id)
  expect(rescue.causeIds).toContain(trade.id)
  expect(next.events.find(event => event.kind === 'flood')?.causeIds).toContain(crossing.id)
  expect(rescue.causeIds).not.toContain(wrongLights.id)
  const [saved, quiet, host] = next.communities
  for (const group of [saved, host]) expect(group.memory?.beliefs).toContainEqual(expect.objectContaining({
    name: tradition.name, sourceEventId: rescue.id,
  }))
  const stranger = { ...aru, tribeId: 'kai' as const }
  expect(welcomes(host, stranger)).toBe(true)
  expect(welcomes(quiet, stranger)).toBe(false)
})
