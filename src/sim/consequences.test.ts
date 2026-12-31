import { expect, it } from 'vitest'
import { advance, newGame, snapshotOf } from './engine'
import { chronicle } from './events'
import { remember } from './history'
import { affectedMap } from './impact'
import { foundSociety } from './population'
import { route } from './route'
import { connect } from './societyTrade'
import type { Automation, Connection, Crisis } from './protocol'

it('связывает повторное бедствие с нужным решением и не дублирует его за один шаг', () => {
  const flood = { kind: 'flood', participants: ['aru'] as const, cellId: 25, title: 'Паводок', reason: 'Ливень.' }
  const first = chronicle(100, [])
  const warning = first.occur(flood)
  const memory = first.occur({ ...flood, kind: 'memory' }, [warning.id])
  const next = chronicle(300, first.events)
  const again = next.occur(flood, [memory.id])
  expect(next.occur(flood)).toBe(again)
  expect(again.id).not.toBe(warning.id)
  expect(again.causeIds).toEqual([memory.id])
  expect(next.events).toHaveLength(3)
  expect(first.events).toHaveLength(2)
})

it('не склеивает рейсы из одного города в два разных адреса одного народа', () => {
  const log = chronicle(17040, [])
  for (const home of [2, 3, 2]) {
    const moment = { participants: ['aru', 'neya'] as const, cellId: 0, title: 'Караван', reason: 'Рейс',
      trade: { homes: [0, home] as const, sender: 0 as const } }
    log.record({ ...moment, kind: 'land-trade' })
    log.occur({ ...moment, kind: 'trade-loss' })
  }
  expect(log.events.map(event => event.trade?.homes[1])).toEqual([2, 2, 3, 3])
  expect(new Set(log.events.map(event => event.id)).size).toBe(4)
  expect(log.events[0].id).toBe('land-trade:aru:neya')
})

it('сохраняет отключение и память в текущем снимке и архиве, затем фиксирует паром', () => {
  const start = newGame('eyra')
  const automation: Automation = {
    cities: [{ tribeId: 'aru', level: 'city', forecasts: 3 }], checked: true, level: 'city',
    uprising: true, blackout: ['aru'],
  }
  const crisis: Crisis = {
    kind: 'flood', phase: 'recovery', eventId: 'flood:aru:17000', tribeId: 'aru', cellId: 25,
    cells: [25], startedAt: 17000, until: 17550,
  }
  const bridge: Connection = {
    path: [25], span: [25], from: 'aru', to: 'neya', mode: 'bridge', closed: true, trips: 4,
  }
  const memory = { relations: [], beliefs: [], moodUntil: 17800, moodReason: 'Мост закрыт.' }
  const communities = start.communities.map(g => ({ ...g, memory }))
  const cut = remember({ ...start, tick: 17400, communities, links: [bridge], automation, crises: [crisis] }, start)
  const resumed = remember({ ...cut, tick: 17700, crises: [], automation: { ...automation, response: 'ferry' },
    links: [{ ...bridge, ferryActive: true }] }, cut)
  const current = snapshotOf(resumed)
  expect(current.automation?.response).toBe('ferry')
  expect(current.communities[0].memory).toEqual(memory)
  const [before, after] = current.history!.slice(-2)
  expect(before).toMatchObject({ tick: 17400, crises: [crisis], automation })
  expect(before.links[0].ferryActive).toBeUndefined()
  expect(before.communities[0].memory).toEqual(memory)
  expect(after).toMatchObject({ tick: 17700, crises: [], links: [{ ferryActive: true }] })
})

it('перекрывает путь в огне, даёт выйти из очага и возвращает корм после восстановления', () => {
  const { map } = newGame('eyra')
  const id = map.starts[0].cellId
  const exit = map.cells[id].neighbors.find(i => map.cells[i].height > 0)!
  const fire: Crisis = {
    kind: 'fire', phase: 'impact', eventId: 'fire', tribeId: 'aru', cellId: id,
    cells: [id], startedAt: 200, until: 600,
  }
  const struck = affectedMap(map, [fire], undefined, 230)
  expect(route(struck, exit, id, false)).toBeNull()
  expect(route(struck, id, exit, false)).toEqual([id, exit])
  const regrowing = affectedMap(map, [{ ...fire, phase: 'recovery' }], undefined, 530)
  expect(regrowing.cells[id].food).toBeGreaterThan(struck.cells[id].food)
  expect(regrowing.cells[id].food).toBeLessThan(map.cells[id].food)
  expect(affectedMap(map, [{ ...fire, phase: 'trace' }], undefined, 601)).toBe(map)
})

function bridgeScenario() {
  const game = newGame('eyra')
  const map = { ...game.map, cells: game.map.cells.slice(0, 3).map((cell, id) => ({
    ...cell, neighbors: id === 1 ? [0, 2] : [1], height: id === 1 ? -0.01 : 0.02,
  })) }
  const groups = game.communities.slice(0, 2).map((g, index) => {
    const home = index * 2
    const base = foundSociety(g, game.map, game.weather!)
    return { ...base, development: { ...base.development, materials: 20 }, food: 80, home, cellId: home, society: { ...base.society, home, port: home,
      skills: ['boats', 'trade'] as const, buildings: ['port'] as const } }
  })
  const link: Connection = { path: [0, 1, 2], span: [0, 1, 2], trips: 4, mode: 'bridge', from: 'aru', to: 'neya' }
  return { map, groups, link }
}

it('возвращает сток под управление плотины в кадре восстановления', () => {
  const state = advance(newGame('2', { legacy: true }), 17240)
  const { source, outlet } = state.communities[0].society!.waterworks!
  const breach: Crisis = { kind: 'damBreak', tribeId: 'aru', phase: 'recovery',
    eventId: 'breach', cellId: source, cells: [source, outlet], startedAt: 17100, until: 17242, blackout: true }
  const damaged = advance({ ...state, crises: [breach], risks: undefined }, 1)
  const restored = advance(damaged, 1)
  expect(damaged.weather?.rivers).toContain(outlet)
  expect(restored.crises?.[0]).toMatchObject({ phase: 'trace', blackout: false })
  expect(restored.history?.at(-1)?.tick).toBe(17242)
  expect(restored.history?.at(-1)?.weather.rivers).not.toContain(outlet)
  expect(restored.map.cells[outlet].river).toBe(false)
  expect(advance(restored, 1).weather?.rivers).toEqual(restored.weather?.rivers)
})

it('обходит завал, сохраняя дорогу, и завершает начатый обход после ремонта', () => {
  const { map: base, groups, link } = bridgeScenario()
  const neighbors = [[1, 3], [0, 2], [1, 3], [0, 2]]
  const map = { ...base, cells: neighbors.map((edges, id) => ({
    ...base.cells[0], id, height: 0.02, neighbors: edges,
  })) }
  const road: Connection = { ...link, mode: 'road', span: [] }
  const slide: Crisis = { kind: 'earthquake', phase: 'impact', eventId: 'quake',
    tribeId: 'aru', cells: [1], cellId: 1, startedAt: 14520, until: 14560 }
  const damage = affectedMap(map, [slide], undefined, 14520)
  const attack = affectedMap(map, [slide, { ...slide, kind: 'war', other: 'neya' }], undefined, 14520)
  const forbidden = connect(groups, [road], attack, attack, 14520, chronicle(14520, []))
  expect(forbidden[0].detour).toBeUndefined()
  expect(groups[0].development.cargo?.neya).toBeUndefined()
  const closed = connect(groups, [road], damage, damage, 14520, chronicle(14520, []))
  expect(closed[0]).toMatchObject({ mode: 'road', closed: true, path: [0, 1, 2], detour: [0, 3, 2] })
  const cargo = groups[0].development.cargo?.neya
  expect(cargo?.path).toEqual([0, 3, 2])
  const arriving = connect(groups, closed, map, map, 14560, chronicle(14560, []))
  expect(arriving[0].closed).toBeFalsy()
  expect(groups[0].development.cargo?.neya).toBe(cargo)
  const arrived = connect(groups, arriving, map, map, cargo!.arrival, chronicle(cargo!.arrival, []))
  expect(arrived[0]).toEqual({ ...road, trips: road.trips + 1 })
})

it.each([0, 2])('закрывает тропу со стороны очага %i и сохраняет число прошлых рейсов', blocked => {
  const { map: base, groups, link } = bridgeScenario()
  const map = { ...base, cells: base.cells.map(cell => ({ ...cell, height: 0.02 })) }
  const trail: Connection = { ...link, mode: 'trail', span: [] }
  const fire: Crisis = { kind: 'fire', phase: 'impact', eventId: 'fire',
    tribeId: 'aru', cells: [blocked], cellId: blocked, startedAt: 7300, until: 7500 }
  const damage = affectedMap(map, [fire], undefined, 7320)
  const closed = connect(groups, [trail], damage, damage, 7320, chronicle(7320, []))
  expect(closed[0]).toEqual({ ...trail, closed: true })
  expect(groups[0].development.cargo?.neya).toBeUndefined()
  expect(route(damage, blocked, 1, false)).toEqual([blocked, 1])
})

it.each([false, true])('применяет торговую блокаду к точной паре при перестановке сторон %s', reverse => {
  const { map, groups, link } = bridgeScenario()
  const war: Crisis = { kind: 'war', phase: 'impact', eventId: 'war',
    tribeId: reverse ? 'neya' : 'aru', home: reverse ? 2 : 3, other: reverse ? 'aru' : 'neya',
    otherHome: reverse ? 3 : 2, cells: [1], cellId: 1, startedAt: 14521, until: 14700 }
  const dispute = affectedMap(map, [war], undefined, 14522)
  const open = connect(groups, [link], dispute, dispute, 14522, chronicle(14522, []))
  expect(open[0].closed).toBeFalsy()
  const affected = affectedMap(map, [{ ...war, home: reverse ? 2 : 0, otherHome: reverse ? 0 : 2 }], undefined, 14523)
  const closed = connect(groups, open, affected, affected, 14523, chronicle(14523, []))
  expect(closed[0].closed).toBe(true)
})

it.each([0, 2])('ждёт восстановления дома в ячейке %i перед возобновлением торговли', home => {
  const { map: base, groups, link } = bridgeScenario()
  const map = { ...base, cells: base.cells.map(cell => ({ ...cell, height: 0.02 })) }
  const road: Connection = { ...link, mode: 'road', span: [] }
  const trace: Crisis = { kind: 'flood', phase: 'trace', eventId: 'rain', impactId: 'high-water', tribeId: 'aru',
    cells: [home], cellId: home, startedAt: 17603, until: 17603 }
  const pending = [{ home, tribeId: home === 0 ? 'aru' as const : 'neya' as const }]
  const damaged = affectedMap(map, [trace], undefined, 17640, undefined, pending)
  expect(route(damaged, 1, home, false)).toEqual([1, home])
  const waiting = connect(groups, [road], damaged, damaged, 17640, chronicle(17640, []))
  expect(waiting[0]).toMatchObject({ closed: true, trips: road.trips })
  expect(groups[0].development.cargo?.neya).toBeUndefined()
  const repaired = affectedMap(map, [trace], undefined, 17760, undefined, [])
  const opened = connect(groups, waiting, repaired, repaired, 17760, chronicle(17760, []))
  expect(opened[0].closed).toBeFalsy()
  expect(groups[0].development.cargo?.neya).toBeDefined()
})

it.each([false, true])('различает два города Нэя при перевозке и возврате груза, обратный порядок %s', reverse => {
  const { map: base, groups: [aru, city], link } = bridgeScenario()
  const map = { ...base, cells: [0, 1, 2, 3].map(id => ({
    ...base.cells[0], id, height: 0.02, neighbors: id === 1 ? [0, 2, 3] : [1],
  })) }
  const neighbor = { ...city, home: 3, cellId: 3, society: { ...city.society, home: 3, port: 3 } }
  const groups = reverse ? [aru, neighbor, city] : [aru, city, neighbor]
  const roads = [2, 3].map((id): Connection => ({ ...link, mode: 'road', span: [], path: [0, 1, id], trips: 1 }))
  const war: Crisis = { kind: 'war', phase: 'impact', eventId: 'war', tribeId: 'aru', home: 0,
    other: 'neya', otherHome: 2, cells: [1], cellId: 1, startedAt: 17000, until: 17500 }
  const limited = affectedMap(map, [war], undefined, 17040)
  const materials = (id: number) => groups.find(group => group.home === id)!.development.materials
  const send = connect(groups, roads, limited, limited, 17040, chronicle(17040, []))
  expect([materials(0), materials(2), materials(3)]).toEqual([20, 20, 18])
  const log = chronicle(17041, [])
  const moving = connect(groups, send, limited, limited, 17041, log)
  expect(log.events).toEqual([])
  expect([materials(2), materials(3)]).toEqual([20, 18])
  const delivered = connect(groups, moving, limited, limited, 17058, chronicle(17058, []))
  expect(delivered.find(road => road.path.at(-1) === 3)?.trips).toBe(2)
  expect([materials(0), materials(2), materials(3)]).toEqual([22, 20, 18])

  // Both cities may exchange cargo at once. Only the embargoed shipment turns back.
  const both = connect(groups, delivered, map, map, 17160, chronicle(17160, []))
  expect([materials(0), materials(2), materials(3)]).toEqual([20, 18, 18])
  const stopped = connect(groups, both, limited, limited, 17161, chronicle(17161, []))
  expect([materials(0), materials(2), materials(3)]).toEqual([20, 20, 18])
  connect(groups, stopped, limited, limited, 17178, chronicle(17178, []))
  expect([materials(0), materials(2), materials(3)]).toEqual([20, 20, 20])

  const next = connect(groups, roads, limited, limited, 17400, chronicle(17400, []))
  const movingCity = groups.findIndex(g => g.home === 3)
  groups[movingCity] = { ...groups[movingCity], home: 1, cellId: 1, society: { ...neighbor.society, home: 1 } }
  const cleared = connect(groups, next, limited, limited, 17401, chronicle(17401, []))
  expect([materials(1), materials(2)]).toEqual([20, 20])
  connect(groups, cleared, limited, limited, 17402, chronicle(17402, []))
  expect([materials(1), materials(2)]).toEqual([20, 20])
})

it('связывает остановку каравана с ударом и не отправляет новый груз из опасной зоны', () => {
  const { map: base, groups, link } = bridgeScenario()
  const map = { ...base, cells: base.cells.map(cell => ({ ...cell, height: 0.02 })) }
  const road: Connection = { ...link, mode: 'road', span: [] }
  const sent = connect(groups, [road], map, map, 14520, chronicle(14520, []))
  expect(groups[0].development.cargo?.neya).toBeDefined()
  const log = chronicle(14521, [])
  const event = log.occur({ kind: 'fire', participants: ['aru'], cellId: 0, title: 'Пожар', reason: 'Засуха' })
  const fire: Crisis = { kind: 'fire', phase: 'impact', eventId: 'alert', impactId: event.id,
    tribeId: 'aru', cells: [0], cellId: 0, startedAt: 14521, until: 14700 }
  const damage = affectedMap(map, [fire], undefined, 14521)
  const stopped = connect(groups, sent, damage, damage, 14521, log)
  expect(log.events.at(-1)).toMatchObject({ kind: 'trade-loss', causeIds: [event.id] })
  expect(stopped[0].detour).toBeUndefined()
  connect(groups, stopped, damage, damage, 14640, chronicle(14640, log.events))
  expect(groups[0].development.cargo?.neya).toBeUndefined()
})

it('доставляет отправленный по воде груз, даже если на пути уже открыли мост', () => {
  const { map, groups, link } = bridgeScenario()
  const ferry = connect(groups, [{ ...link, mode: 'ferry' }], map, map, 14880, chronicle(14880, []))
  const cargo = groups[0].development.cargo?.neya
  expect(cargo?.seaborne).toBe(true)
  const arriving = chronicle(cargo!.arrival, [])
  const delivered = connect(groups, [{ ...ferry[0], mode: 'bridge' }], map, map, cargo!.arrival, arriving)
  expect(delivered[0].trips).toBe(link.trips + 1)
  expect(arriving.events.some(e => e.kind === 'trade-loss')).toBe(false)
})

it('останавливает сухопутный рейс без двойной потери груза и возобновляет обмен на лодках', () => {
  const { map, groups, link } = bridgeScenario()
  const before = connect(groups, [link], map, map, 17280, chronicle(17280, []))
  expect(groups[0].development.cargo?.neya).toBeDefined()
  const automation: Automation = { cities: [], checked: true, uprising: true, blackout: ['aru'] }
  const locked = affectedMap(map, [], automation, 17281)
  const stopped = connect(groups, before, locked, locked, 17281, chronicle(17281, []))
  expect(stopped[0]).toMatchObject({ closed: true, mode: 'bridge', trips: 4 })
  expect(groups[0].development.cargo?.neya).toBeUndefined()
  expect(groups[0].food).toBeCloseTo(79.4)
  connect(groups, stopped, locked, locked, 17400, chronicle(17400, []))
  expect(groups[0].food).toBeCloseTo(79.4)
  const boats = affectedMap(map, [], { ...automation, response: 'ferry' }, 17760, 1)
  const ferry = connect(groups, stopped, boats, boats, 17760, chronicle(17760, []))
  expect(ferry[0]).toMatchObject({ closed: true, ferryActive: true, mode: 'bridge' })
  expect(groups[0].development.cargo?.neya?.seaborne).toBe(true)
  const delivered = connect(groups, ferry, boats, boats, 17784, chronicle(17784, []))
  expect(delivered[0].trips).toBe(5)
  const restored = connect(groups, delivered, map, map, 17900, chronicle(17900, []))
  expect(restored[0].closed).toBeFalsy()
  expect(restored[0].ferryActive).toBeFalsy()
})

it('не блокирует мост соседнего города того же народа, сохранившего управление', () => {
  const { map, groups, link } = bridgeScenario()
  const automation: Automation = {
    cities: [{ tribeId: 'aru', home: 3, forecasts: 2, level: 'city' },
      { tribeId: 'aru', home: 0, forecasts: 0, level: 'advice' }],
    blackout: ['aru'], checked: true, uprising: true, level: 'city',
  }
  const local = affectedMap(map, [], automation, 17520)
  const active = connect(groups, [link], local, local, 17520, chronicle(17520, []))
  expect(active[0].closed).toBeFalsy()
  expect(groups[0].development.cargo?.neya).toBeDefined()
})

it('возвращает паром только к той переправе, где жители подали сигнал', { timeout: 20000 }, () => {
  const end = advance(newGame('9'), 18000)
  const signal = end.events.find(event => event.kind === 'automation-ferry')
  expect(signal).toBeDefined()
  expect(end.links?.filter(link => link.mode === 'bridge' && link.closed).length).toBeGreaterThan(1)
  const ferries = end.links?.filter(link => link.ferryActive) ?? []
  expect(ferries).toHaveLength(1)
  expect(ferries[0].span).toContain(signal!.cellId)
  expect(end.events.at(-1)?.cellId).toBe(signal!.cellId)
  expect(end.events.filter(event => event.kind === 'automation-check')).toHaveLength(1)
})

it('сохраняет решения последней минуты при переходе через 29:00 одним пакетом', { timeout: 20000 }, () => {
  const near = advance(newGame('eyra'), 17399)
  expect(near.automation?.checked).toBeFalsy()
  const finish = advance(near, 601)
  expect(finish.automation?.checked).toBe(true)
  expect(finish.automation?.uprising).toBe(false)
  const decision = advance(near, 1)
  expect(snapshotOf(advance(decision, 1)).automation).toEqual(advance(near, 2).automation)
  const frames = finish.history!
  for (const tick of [17400, 17700, 18000]) {
    const matches = frames.filter(f => f.tick === tick)
    expect(matches).toHaveLength(1)
    expect(matches[0].automation?.checked).toBe(true)
    expect(matches[0].automation?.uprising).toBe(false)
  }
  expect(near.automation?.checked).toBeFalsy()
  expect(finish.events.find(e => e.id === 'finished')?.causeIds).toContain('bridge:aru:neya')
  expect(finish.communities.find(g => g.tribeId === 'aru')?.memory?.beliefs.some(b => b.hospitality)).toBe(true)
  const seen = new Set<string>()
  for (const event of finish.events) {
    expect(event.causeIds.every(id => seen.has(id)), event.id).toBe(true)
    expect(seen.has(event.id)).toBe(false)
    seen.add(event.id)
  }
})
