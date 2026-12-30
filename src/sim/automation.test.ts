import { expect, it, vi } from 'vitest'
import * as random from '../world/random'
import type { Cell, WorldMap } from '../world/types'
import { planetAuthority, stepAutomation, uprising } from './automation'
import { capturedCity } from './cityPower'
import { advance, initializeGame, newGame } from './engine'
import type { SimState } from './engine'
import { chronicle } from './events'
import { accessTo, affectedMap } from './impact'
import type { Automation, Connection, Crisis } from './protocol'

it.each([
  ['advice', 0, false],
  ['city', 0.049, true],
  ['city', 0.05, false],
  ['defense', 0.149, true],
  ['defense', 0.15, false],
] as const)('проверяет риск для %s с броском %s: %s', (level, draw, expected) => {
  expect(uprising(level, draw)).toBe(expected)
})

const cells: Cell[] = [0.02, -0.01, 0.03, 0.04].map((height, id) => ({
  id, height, direction: [0, 0, 1], moisture: 0.5, biome: id === 1 ? 'shallow' : 'grass',
  freshWater: false, food: 1, neighbors: [[1, 3], [0, 2], [1], [0]][id], downstream: null,
}))
const starts = [{ tribeId: 'aru', cellId: 0 }, { tribeId: 'neya', cellId: 2 }, { tribeId: 'kai', cellId: 3 }] as const
const map: WorldMap = { seed: '9', generatorVersion: 1, seaLevel: 0, cells, starts, faces: [], usedFallback: false }
const bridge: Connection = { from: 'aru', to: 'neya', mode: 'bridge', path: [0, 1, 2], span: [0, 1, 2], trips: 4 }
const road: Connection = { from: 'aru', to: 'kai', mode: 'road', path: [0, 3], span: [], trips: 5 }
const weather = { temperature: 18, rain: 0.3, snow: 0, regions: [], rivers: [], ice: 0 }

function world(seed = '9'): SimState {
  const initial = initializeGame({ ...map, seed })
  return {
    ...initial, weather, links: [bridge, road],
    communities: initial.communities.map(group => ({
      ...group,
      society: {
        home: group.home, ancestry: [group.tribeId], skills: ['boats', 'power', 'transport'],
        buildings: ['city', 'plant'], generation: 1, endurance: 1, adaptation: 1, trips: 4,
        local: { ...weather, biome: 'grass', freshWater: false, food: 1 },
      },
    })),
  }
}

function step(state: SimState, tick: number): SimState {
  const log = chronicle(tick, state.events)
  const automation = stepAutomation({ ...state, tick }, log)
  return { ...state, tick, events: log.events, automation }
}

function ready(state: SimState, cities: Automation['cities']): SimState {
  return { ...state, automation: { cities, checked: false, uprising: false, blackout: [] } }
}

const city = { tribeId: 'aru', home: 0, level: 'city', forecasts: 2 } as const

function twoAru(seed = '9'): SimState {
  const state = world(seed)
  const [first, neya, second] = state.communities
  return { ...state, communities: [first, { ...second, tribeId: 'aru' }, neya] }
}

const war: Crisis = {
  kind: 'war', phase: 'impact', tribeId: 'aru', other: 'neya', cellId: 0, cells: [0],
  eventId: 'war:aru:neya:16000', startedAt: 16000, until: 16110,
}

function withCrisis(state: SimState, crisis: Crisis): SimState {
  return { ...state, crises: [crisis], events: [...state.events, {
    id: crisis.eventId, tick: crisis.startedAt, kind: crisis.kind, cellId: crisis.cellId,
    participants: [crisis.tribeId], title: 'Угроза городу', reason: 'Службы обнаружили угрозу.', causeIds: [],
  }] }
}

it('передаёт службы после двух видимых и подтверждённых прогнозов в мире без кризисов', () => {
  const early = step({ ...world('eyra'), weather: { ...weather, rain: 0.8 } }, 14999)
  expect(early.automation).toBeUndefined()
  const warning = step(early, 15240)
  expect(warning.automation?.cities[0]).toEqual({ tribeId: 'aru', home: 0, level: 'advice', forecasts: 0 })
  const notice = warning.events.find(event => event.kind === 'automation-alert' && event.participants[0] === 'aru')
  expect(notice).toMatchObject({ tick: 15240, cellId: 0 })
  const first = step(warning, 15300)
  expect(first.automation?.cities[0]).toEqual({ tribeId: 'aru', home: 0, level: 'advice', forecasts: 1 })
  expect(step(first, 15300).automation).toEqual(first.automation)
  expect(first.events.find(event => event.kind === 'automation-confirmed-alert')).toMatchObject({ causeIds: [notice?.id] })
  const second = step(step(first, 15540), 15600)
  expect(second.automation?.cities[0]).toEqual(city)
  const successes = second.events.filter(event => event.kind === 'automation-confirmed-alert' && event.participants[0] === 'aru')
  expect(second.events.find(event => event.kind === 'automation-city')).toMatchObject({
    causeIds: successes.map(event => event.id),
  })
  const checked = step(second, 17400)
  const benefit = step(checked, 17700)
  const final = step(benefit, 18000)
  expect(final.automation).toMatchObject({ checked: true, level: 'city', uprising: false, blackout: [] })
  expect(final.automation?.response).toBeUndefined()
  const benefitEvent = benefit.events.find(event => event.kind === 'automation-benefit')
  expect(benefitEvent?.causeIds[0]).toBe(checked.automation?.eventId)
  expect(second.events.find(event => event.id === benefitEvent?.causeIds[1])).toMatchObject({ kind: 'automation-confirmed-alert' })
  expect(final.events.at(-1)).toMatchObject({ kind: 'automation-peace', tick: 18000, causeIds: [benefitEvent?.id] })
})

it.each([
  { weather: { ...weather, rain: 0.9 } },
  { seaLevel: 0.019 },
])('не засчитывает предупреждение, когда наблюдения изменились: %o', changes => {
  const warning = step(world(), 15240)
  const next = step({ ...warning, ...changes }, 15300)
  expect(next.automation?.cities[0].forecasts).toBe(0)
  expect(next.events.some(event => event.kind === 'automation-forecast' && event.participants[0] === 'aru')).toBe(false)
})

it('учитывает раннюю эвакуацию единожды по ID сбывшейся угрозы', () => {
  const crisis: Crisis = {
    ...war, kind: 'flood', eventId: 'warning:aru:16000', impactId: 'flood:aru:16001', forecast: true, evacuated: 20,
  }
  const warning = step(withCrisis(world(), { ...crisis, phase: 'warning' }), 16000)
  expect(warning.automation?.cities[0].forecasts).toBe(0)
  const flooded = withCrisis(warning, { ...crisis, eventId: crisis.impactId!, startedAt: 16001 })
  const impact = step({ ...flooded, crises: [crisis] }, 16001)
  const recovery = step({ ...impact, crises: [{ ...crisis, phase: 'recovery' }] }, 16002)
  expect(recovery.automation?.cities[0].forecasts).toBe(1)
  expect(recovery.events.filter(event => event.kind === 'automation-evacuation')).toMatchObject([
    { causeIds: [crisis.eventId, crisis.impactId], tick: 16001 },
  ])
  const nextCrisis = { ...crisis, eventId: 'damBreak:aru:16100', impactId: undefined, kind: 'damBreak', cellId: 3, startedAt: 16100 } as const
  const next = step(withCrisis(recovery, nextCrisis), 16100)
  expect(next.automation?.cities[0]).toEqual(city)
  expect(next.events.filter(event => event.kind === 'automation-evacuation').at(-1)?.causeIds).toEqual([nextCrisis.eventId])
})

it('передаёт службы только по подтверждениям для текущего города', () => {
  const oldCrisis: Crisis = { ...war, kind: 'flood', eventId: 'flood:aru:16001', forecast: true, evacuated: 20 }
  const oldCity = step(withCrisis(world(), oldCrisis), 16001)
  const relocated = { ...oldCity, communities: oldCity.communities.map(group => group.tribeId === 'aru'
    ? { ...group, home: 3 } : group) }
  const newCrisis: Crisis = { ...oldCrisis, cellId: 3, eventId: 'flood:aru:16101', startedAt: 16101 }
  const newCity = step(withCrisis(relocated, newCrisis), 16101)
  expect(newCity.automation?.cities[0]).toEqual({ tribeId: 'aru', home: 3, level: 'advice', forecasts: 1 })
  expect(newCity.events.some(event => event.kind === 'automation-city' && event.participants[0] === 'aru')).toBe(false)
})

it('засчитывает эвакуацию пострадавшему городу среди двух городов одного народа', () => {
  const crisis: Crisis = { ...war, home: 0, cellId: 3, cells: [3], kind: 'flood', eventId: 'flood:aru:16001', forecast: true, evacuated: 20 }
  const first = step(withCrisis(twoAru(), crisis), 16001)
  const secondCrisis = { ...crisis, eventId: 'flood:aru:16101', startedAt: 16101 }
  const promoted = step(withCrisis(first, secondCrisis), 16101)
  const aruCities = [city, { tribeId: 'aru', home: 3, level: 'advice', forecasts: 0 }]
  for (const communities of [promoted.communities, [...promoted.communities].reverse()]) {
    const next = step({ ...promoted, communities }, 16102)
    expect(next.automation?.cities.filter(record => record.tribeId === 'aru').sort((a, b) => a.home! - b.home!))
      .toEqual(aruCities)
  }
  expect(promoted.events.filter(event => event.kind === 'automation-evacuation')).toMatchObject([{ cellId: 0 }, { cellId: 0 }])
})

it('сбрасывает полномочия после переезда в другой город', () => {
  const state = step(ready(world(), [city]), 16001)
  const communities = state.communities.map(group => group.tribeId === 'aru' ? { ...group, home: 3 } : group)
  expect(step({ ...state, communities }, 16002).automation?.cities[0])
    .toEqual({ tribeId: 'aru', home: 3, level: 'advice', forecasts: 0 })
})

it('оставляет оба города на советах, когда адрес старых полномочий установить нельзя', () => {
  const state = ready(twoAru(), [{ tribeId: 'aru', level: 'defense', forecasts: 2 }])
  const next = step(state, 16001)
  expect(next.automation?.cities.slice(0, 2)).toEqual([
    { tribeId: 'aru', home: 0, level: 'advice', forecasts: 0 },
    { tribeId: 'aru', home: 3, level: 'advice', forecasts: 0 },
  ])
})

it('передаёт оборону только городской автоматике при затяжной действующей войне', () => {
  const state = ready(withCrisis(world(), war), [city])
  expect(step(state, 16099).automation?.cities[0].level).toBe('city')
  expect(step({ ...state, crises: [{ ...war, phase: 'recovery' }] }, 16100).automation?.cities[0].level).toBe('city')
  const delegated = step(state, 16100)
  expect(delegated.automation?.cities[0].level).toBe('defense')
  expect(delegated.events.find(event => event.kind === 'automation-defense')).toMatchObject({ causeIds: [war.eventId] })
  expect(delegated.automation?.cities[1].level).toBe('advice')
})

it.each([true, false])('учитывает оба адреса сторон при передаче обороны, Ару первым: %s', aruFirst => {
  const log = chronicle(15700, [])
  const civil = [0, 3].map(cellId => log.occur({ kind: 'automation-city', participants: ['aru'], cellId,
    title: 'Город передал управление службами', reason: 'Город получил подтверждение прогноза.' }))
  const impactId = 'war:aru:neya:16000:impact'
  const parties: Pick<Crisis, 'tribeId' | 'home' | 'other' | 'otherHome'> = aruFirst
    ? { tribeId: 'aru', home: 3, other: 'neya', otherHome: 2 }
    : { tribeId: 'neya', home: 2, other: 'aru', otherHome: 3 }
  const armed = { ...war, ...parties, impactId }
  const initial = withCrisis({ ...twoAru(), events: log.events }, { ...armed, eventId: impactId })
  const delegated = step(ready(withCrisis(initial, armed), [city, { ...city, home: 3 }, { ...city, tribeId: 'neya', home: 2 }]), 16100)
  expect(delegated.automation?.cities.map(record => record.level)).toEqual(['city', 'defense', 'defense'])
  expect(delegated.events.filter(event => event.kind === 'automation-defense')).toMatchObject([
    { cellId: 3, causeIds: [impactId, civil[1].id] },
    { cellId: 2, causeIds: [impactId] },
  ])
})

it.each([1, 5, 20])('делает одну планетарную проверку с максимальными полномочиями для %i городов', count => {
  const state = world('1') // 0.128…: городские полномочия безопасны, оборонные дают восстание.
  const cities = Array.from({ length: count }, (_, index): Automation['cities'][number] => ({
    tribeId: index === count - 1 ? 'aru' : 'kai', level: index === count - 1 ? 'defense' : 'city', forecasts: 2,
  }))
  const communities = [state.communities[0], ...Array.from({ length: count - 1 }, () => state.communities[2])]
  const before = step(ready({ ...state, communities }, cities), 17399)
  expect(before.automation?.checked).toBe(false)
  const checked = step(before, 17400)
  const next = step(step(checked, 17400), 17401)
  expect(next.automation).toMatchObject({ checked: true, level: 'defense', uprising: true })
  expect(next.automation?.blackout).toEqual(count === 1 ? ['aru'] : ['aru', 'kai'])
  expect(next.events.filter(event => event.kind === 'automation-check')).toMatchObject([{ tick: 17400 }])
  expect(before.automation?.checked).toBe(false)
})

it.each([1, 5, 20])('сохраняет максимальные полномочия для %i записей одного народа при перестановке', count => {
  const state = world('1')
  const oldCities = Array.from({ length: count }, (_, index): Automation['cities'][number] => ({
    tribeId: 'aru', level: index === count - 1 ? 'defense' : 'city', forecasts: index === count - 1 ? 2 : 5 + index,
  }))
  const reverse = [...oldCities].reverse()
  const communities = Array.from({ length: count }, () => state.communities[0])
  const last = step(ready({ ...state, communities }, oldCities), 17400)
  const first = step(ready({ ...state, communities }, reverse), 17400)
  expect(last.automation).toMatchObject({ checked: true, level: 'defense', uprising: true, blackout: ['aru'] })
  expect(last.automation?.cities.every(record => record.home === 0)).toBe(true)
  expect(last.automation).toEqual(first.automation)
  expect(last.events).toEqual(first.events)
  expect(planetAuthority(oldCities)).toBe('defense')
  expect(planetAuthority(reverse)).toBe('defense')
})

it('без автоматизации отмечает проверку с нулевым риском без броска', () => {
  const state = { ...world(), communities: [] }
  const stream = vi.spyOn(random, 'randomStream')
  try {
    const result = step(state, 17400)
    expect(result.automation).toMatchObject({ checked: true, uprising: false, blackout: [] })
    expect(result.automation?.level).toBeUndefined()
    expect(stream).not.toHaveBeenCalled()
    expect(planetAuthority([])).toBeUndefined()
  } finally {
    stream.mockRestore()
  }
})

function withCustom(state: SimState, cellId = 1): SimState {
  const log = chronicle(10100, state.events)
  const rescue = log.occur({ kind: 'rescue', cellId, participants: ['aru', 'neya'],
    title: 'Спасение на переправе', reason: 'Лодки спасли соседей.' })
  return {
    ...state, events: log.events, communities: state.communities.map(group => group.tribeId === 'neya' ? {
      ...group, memory: { relations: [], beliefs: [{
        name: 'Огни переправы', cellId, sourceEventId: rescue.id,
        foundedAt: 10100, hospitality: true, reason: rescue.reason, practice: 'Зажигать огни у воды.',
      }] },
    } : group),
  }
}

function smallLockdown() {
  const state = world('80')
  const inland = { ...state.map, cells: cells.map(cell => ({ ...cell, height: 0.02 })) }
  const communities = state.communities.slice(0, 2).map(group => ({
    ...group, society: { ...group.society!, buildings: ['city'] as const },
  }))
  const link: Connection = { ...bridge, mode: 'road', span: [] }
  return { link, state: { ...state, map: inland, communities, links: [link] } }
}

it('снимает последнюю блокаду при переезде в партии 80 и связывает восстановление с переселением', () => {
  const { state, link } = smallLockdown()
  const checked = step(ready(state, [city]), 17400)
  expect(checked.automation).toMatchObject({ checked: true, level: 'city', uprising: true, blackout: ['aru'] })
  expect(accessTo(affectedMap(state.map, [], checked.automation, 17400), link).closed).toBe(true)
  const log = chronicle(17451, checked.events)
  const move = log.occur({ kind: 'resettled', participants: ['aru'], cellId: 1,
    title: 'Новый дом', reason: 'Жители переселились на сухой склон.' })
  const communities = checked.communities.map(group => group.tribeId === 'aru'
    ? { ...group, home: 1, cellId: 1, society: { ...group.society!, home: 1 } } : group)
  const relocated = step({ ...checked, communities, events: log.events }, 17451)
  const newRoad = { ...link, path: [1, 2], closed: true }
  expect(relocated.automation).toMatchObject({ checked: true, level: 'city', uprising: true, blackout: [], cities: [
    { tribeId: 'aru', home: 1, level: 'advice', forecasts: 0 },
    { tribeId: 'neya', home: 2, level: 'advice', forecasts: 0 },
  ] })
  expect(capturedCity(relocated.automation, 'aru', 0)).toBe(false)
  expect(capturedCity(relocated.automation, 'aru', 1)).toBe(false)
  const response = step({ ...relocated, links: [newRoad] }, 17700)
  const final = step(response, 18000)
  expect(final.automation).toMatchObject({ checked: true, level: 'city', uprising: true, response: 'restored', blackout: [] })
  expect(accessTo(affectedMap(state.map, [], final.automation, 18000), newRoad).closed).toBeFalsy()
  expect(final.events.filter(event => event.kind === 'automation-check')).toHaveLength(1)
  const release = final.events.find(event => event.kind === 'automation-relocated')
  expect(release).toMatchObject({ cellId: 1, causeIds: [checked.automation?.eventId, move.id] })
  expect(response.events.at(-1)).toMatchObject({ kind: 'automation-response', causeIds: [checked.automation?.eventId, release?.id] })
  expect(final.events.at(-1)).toMatchObject({ kind: 'automation-restored', reason: expect.stringMatching(/пересел|переезд/i) })
  expect(final.events.at(-1)?.participants).toEqual(['aru'])
})

it.each([true, false])('не считает переезд восстановлением при гибели или блокаде второго города, гибель: %s', died => {
  const { state } = smallLockdown()
  const checked = step(ready({ ...state, links: [] }, [city, { ...city, tribeId: 'neya', home: 2 }]), 17400)
  const communities = checked.communities.map(group => group.tribeId === 'aru'
    ? { ...group, home: 1, cellId: 1, society: { ...group.society!, home: 1 } }
    : { ...group, population: died ? 0 : group.population })
  const after = step({ ...checked, communities }, 17451)
  expect(after.automation?.blackout).toEqual(died ? [] : ['neya'])
  const final = step(step(after, 17700), 18000)
  expect(final.automation?.response).toBe('isolated')
  expect(final.events.some(event => event.kind === 'automation-restored')).toBe(false)
  expect(final.events.some(event => event.kind === 'automation-site-lost')).toBe(died)
})

it('отмечает сильнейший город и не выбирает мост от незахваченного города того же народа', () => {
  const initial = withCustom(ready({ ...twoAru(), links: [bridge] }, [{ ...city, home: 3, level: 'defense' }]))
  const checked = step(initial, 17400)
  expect(checked.events.at(-1)).toMatchObject({ kind: 'automation-check', cellId: 3 })
  const final = step(step(checked, 17700), 18000)
  expect(final.automation?.response).toBe('isolated')
  expect(final.events.at(-1)).toMatchObject({ kind: 'automation-isolated', cellId: 3 })
})

it('восстанавливает захваченный город от соседнего независимого города того же народа', () => {
  const link = { ...road, to: 'aru' } as const
  const initial = ready({ ...twoAru(), links: [link] }, [city])
  const final = step(step(step(initial, 17400), 17700), 18000)
  expect(final.automation).toMatchObject({ response: 'restored', blackout: [] })
})

it('отвечает на захват огнями в 29:30 и открывает паром у закрытого моста в 30:00', () => {
  const initial = withCustom(ready(world(), [city]))
  const checked = step(initial, 17400)
  expect(checked.automation).toMatchObject({ checked: true, level: 'city', uprising: true, blackout: ['aru'] })
  expect(step(checked, 17699).events).toEqual(checked.events)
  const rescue = step(checked, 17700)
  expect(rescue.automation?.response).toBeUndefined()
  expect(rescue.events.at(-1)).toMatchObject({
    kind: 'automation-response', tick: 17700, cellId: 1, participants: ['aru', 'neya'],
    causeIds: [checked.automation?.eventId, initial.events[0].id],
  })
  const final = step(rescue, 18000)
  expect(final.automation).toMatchObject({ response: 'ferry', blackout: ['aru'] })
  expect(final.events.at(-1)).toMatchObject({
    id: final.automation?.eventId, kind: 'automation-ferry', tick: 18000, cellId: 1,
    participants: ['aru', 'neya'], causeIds: [rescue.automation?.eventId],
  })
})

it.each([0, 2])('не обещает паром с повреждённым причалом в городе %i до возвращения жителей', home => {
  const checked = step(withCustom(ready({ ...world(), links: [bridge] }, [city])), 17400)
  const tribeId = home === 0 ? 'aru' : 'neya'
  const impact: Crisis = { kind: 'flood', phase: 'impact', eventId: 'rain', impactId: 'high-water', tribeId,
    cells: [home], cellId: home, startedAt: 17450, until: 17498 }
  const risks = { rain: {}, floodedHomes: [{ tribeId, home, impact, level: 0.045 }] } satisfies SimState['risks']
  const warning = step({ ...checked, risks }, 17700)
  const waiting = step(warning, 18000)
  expect(waiting.automation?.response).toBe('isolated')
  const returned = step({ ...warning, risks: { rain: {}, floodedHomes: [] } }, 18000)
  expect(returned.automation?.response).toBe('ferry')
  for (const state of [waiting, returned]) {
    const terrain = affectedMap(state.map, [], state.automation, 18000, 1, state.risks?.floodedHomes)
    expect(!!accessTo(terrain, bridge).ferryActive).toBe(state.automation?.response === 'ferry')
  }
})

it('не использует независимые службы, пока пострадавший город не восстановлен', () => {
  const checked = step(ready({ ...world(), links: [road] }, [city]), 17400)
  const impact: Crisis = { kind: 'flood', phase: 'impact', eventId: 'rain', tribeId: 'kai',
    cells: [3], cellId: 3, startedAt: 17450, until: 17498 }
  const risks = { rain: {}, floodedHomes: [{ tribeId: 'kai', home: 3, impact, level: 0.045 }] } satisfies SimState['risks']
  const warned = step({ ...checked, risks }, 17700)
  expect(step(warned, 18000).automation?.response).toBe('isolated')
  expect(step({ ...warned, risks: undefined }, 18000).automation?.response).toBe('restored')
})

it.each([true, false])('блокирует только переправу между воюющими городами, Ару отправитель: %s', aruFirst => {
  const link: Connection = aruFirst ? bridge : {
    ...bridge, from: bridge.to, to: bridge.from, path: [...bridge.path].reverse(), span: [...bridge.span].reverse(),
  }
  const initial = withCustom(ready({ ...twoAru(), links: [link] }, [city]))
  const response = step(step(initial, 17400), 17700)
  const battle = { ...war, home: 0, otherHome: 2 }
  const blocked = step(withCrisis(response, battle), 18000)
  const open = step(withCrisis(response, { ...battle, home: 3 }), 18000)
  expect(blocked.automation?.response).toBe('isolated')
  expect(open.automation?.response).toBe('ferry')
})

it('возвращает управление при наличии пути к независимым службам, когда обычай относится к другому месту', () => {
  const initial = withCustom(ready(world(), [city]), 3)
  const response = step(step(initial, 17400), 17700)
  const final = step(response, 18000)
  expect(final.automation).toMatchObject({ response: 'restored', blackout: [] })
  expect(final.events.at(-1)).toMatchObject({ kind: 'automation-restored', causeIds: [response.automation?.eventId] })
})

it.each([
  ['impact', true, 'isolated'],
  ['recovery', true, 'isolated'],
  ['trace', false, 'restored'],
] as const)('учитывает доступность обычной станции после остановки АЭС в фазе %s', (phase, blackout, outcome) => {
  const state = world()
  const communities = state.communities.map(group => group.tribeId === 'kai' && group.society
    ? { ...group, society: { ...group.society, nuclear: 'stopped' as const } } : group)
  const initial = ready({ ...state, communities, links: [road] }, [city])
  const response = step(step(initial, 17400), 17700)
  const accident: Crisis = {
    kind: 'plantAccident', phase, blackout, tribeId: 'kai', eventId: 'plantAccident:kai:1:17720',
    startedAt: 17920, until: 18020, cellId: 1, cells: [1],
  }
  const final = step(withCrisis(response, accident), 18000)
  expect(final.automation).toMatchObject({ response: outcome, blackout: blackout ? ['aru'] : [] })
})

it.each([
  ['impact', 'isolated'], ['recovery', 'isolated'], ['trace', 'restored'],
] as const)('учитывает затопление дома и порта резервного города в фазе %s', (phase, outcome) => {
  const state = world()
  const communities = state.communities.map(group => group.tribeId === 'kai' && group.society
    ? { ...group, society: { ...group.society, port: 1 } } : group)
  const initial = ready({ ...state, communities, links: [road] }, [city])
  const response = step(step(initial, 17400), 17700)
  for (const cellId of [1, 3]) {
    const flood: Crisis = {
      kind: 'damBreak', phase, blackout: phase !== 'trace', tribeId: 'neya', home: 2,
      eventId: 'damBreak:neya:17920', startedAt: 17920, until: 18020, cellId, cells: [cellId],
    }
    expect(step(withCrisis(response, flood), 18000).automation?.response, `затопленная ячейка ${cellId}`).toBe(outcome)
  }
})

it('оставляет регион изолированным, если паром потерял берег и независимые службы недоступны', () => {
  const initial = withCustom(ready({ ...world(), links: [bridge] }, [city, { ...city, tribeId: 'neya', home: 2 }]))
  const response = step(step(initial, 17400), 17700)
  const final = step({ ...response, seaLevel: 0.025 }, 18000)
  expect(final.automation).toMatchObject({ response: 'isolated', blackout: ['aru', 'neya'] })
  expect(final.events.at(-1)).toMatchObject({ kind: 'automation-isolated', causeIds: [response.automation?.eventId] })
})

it('не открывает паром через затопленный подъезд к сухому причалу', () => {
  const worldState = world()
  const communities = worldState.communities.map(group => group.tribeId === 'aru' ? { ...group, home: 4 } : group)
  const initial = withCustom(ready({ ...worldState, communities }, [
    { ...city, home: 4 }, { ...city, tribeId: 'neya', home: 2 }, { ...city, tribeId: 'kai', home: 3 },
  ]))
  const approach = { ...bridge, path: [4, 3, ...bridge.path] }
  const alteredMap = { ...map, cells: [...cells.map(cell => cell.id === 3 ? { ...cell, height: -0.01 } : cell),
    { ...cells[0], id: 4, neighbors: [3] }] }
  const response = step(step({ ...initial, links: [approach], map: alteredMap }, 17400), 17700)
  expect(step(response, 18000).automation?.response).toBe('isolated')
})

it('в реальной партии Эйры одинаково проверяет риск с пакетированием шагов и сохраняет мост', () => {
  const before = advance(newGame('eyra'), 17399)
  const single = advance(advance(before, 1), 1)
  const batch = advance(before, 2)
  expect(batch.automation).toEqual(single.automation)
  expect(batch.events).toEqual(single.events)
  expect(batch.events.filter(event => event.kind === 'automation-check')).toMatchObject([{ tick: 17400 }])
  const end = advance(batch, 599)
  expect(end.automation).toMatchObject({ checked: true, level: 'city', uprising: false })
  expect(end.links).toEqual(expect.arrayContaining([expect.objectContaining({ mode: 'bridge' })]))
  expect(end.events).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'automation-peace', tick: 18000 })]))
})

it('оставляет решения диспетчерам, когда подтверждались только прогнозы спокойной погоды', () => {
  const first = step(step(world(), 15240), 15300)
  const second = step(step(first, 15540), 15600)
  expect(second.automation?.cities[0]).toEqual({ tribeId: 'aru', home: 0, level: 'advice', forecasts: 2 })
  expect(second.events.some(event => event.kind === 'automation-city')).toBe(false)
})

it.each([['9', 'ferry'], ['20', 'restored'], ['70', 'isolated']] as const)('завершает реальную партию %s исходом %s', (seed, response) => {
  const state = advance(newGame(seed), 18000)
  expect(state.automation).toMatchObject({ checked: true, uprising: true, response })
  const event = state.events.find(event => event.id === state.automation?.eventId)
  expect(event).toMatchObject({ kind: `automation-${response}`, tick: 18000 })
  if (response === 'restored') {
    expect(state.automation?.blackout).toEqual([])
    expect(state.automation?.cities.some(city => city.level === 'advice')).toBe(true)
  } else if (response === 'ferry') {
    const crossing = state.links?.find(link => link.mode === 'bridge' && event?.participants.includes(link.from)
      && event?.participants.includes(link.to) && event.cellId === link.span[Math.floor(link.span.length / 2)])
    expect(crossing).toMatchObject({ closed: true, ferryActive: true })
  } else {
    expect(state.automation?.blackout.length).toBeGreaterThan(0)
  }
})
