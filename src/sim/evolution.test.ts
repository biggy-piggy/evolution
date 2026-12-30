import { expect, test } from 'vitest'
import type { Cell, WorldMap } from '../world/types'
import { advance, newGame } from './engine'
import type { SimState } from './engine'
import { chronicle } from './events'
import { evolve, foundSocieties } from './evolution'
import { build } from './knowledge'
import { foundSociety, sustain } from './population'
import type { ClimateView, Connection, StoryEvent } from './protocol'
import { establish } from './settlements'
import { connect } from './societyTrade'
import { live } from './societyTravel'

const mild: ClimateView = { temperature: 18, rain: 0.6, snow: 0, ice: 0, rivers: [], regions: [] }

function coast(): WorldMap {
  const cells: Cell[] = [0.02, -0.01, 0.025, 0.04, 0.04].map((height, id) => ({
    id, height, direction: [id * 0.03, 0, 1], moisture: 0.65,
    biome: id === 1 ? 'shallow' : 'grass', freshWater: id !== 1, food: id === 1 ? 0 : 0.85,
    neighbors: [[1, 3], [0, 2], [1, 4], [0], [2]][id], downstream: null,
  }))
  return {
    seaLevel: 0, cells, faces: [], starts: [{ tribeId: 'aru', cellId: 0 }, { tribeId: 'neya', cellId: 2 }],
    seed: 'fixture', generatorVersion: 1, usedFallback: false,
  }
}

function runner(map: WorldMap, weather = mild) {
  let groups = foundSocieties(map, weather, establish(map, {}))
  let links: readonly Connection[] = []
  let events: readonly StoryEvent[] = []
  return {
    get groups() { return groups },
    get links() { return links },
    get events() { return events },
    step(tick: number, current = map, climate = weather, nextWater = current.seaLevel) {
      const log = chronicle(tick, events)
      const state = evolve(groups, links, 123, current, climate, tick, nextWater, log)
      groups = state.communities
      links = state.links
      events = log.events
    },
  }
}

test('founding records a real home, ancestry and local conditions without mutating B settlements', () => {
  const map = coast()
  const original = establish(map, {})
  const groups = foundSocieties(map, mild, original)
  expect(original[0].society).toBeUndefined()
  expect(groups[0].society).toMatchObject({
    home: 0, ancestry: ['aru'], buildings: ['camp'], local: { biome: 'grass', food: 0.85, freshWater: true },
  })
})

test('facing ports exchange cargo after sailing and build a bridge over the water in the last epoch', () => {
  const sim = runner(coast())
  let ferryTick = 0
  let firstDelivery = 0
  let bridgeTick = 0
  for (let tick = 1; tick <= 18000; tick++) {
    sim.step(tick)
    const ferry = sim.links.find(link => link.mode === 'ferry')
    if (ferry) {
      ferryTick ||= tick
      if (ferry.trips) firstDelivery ||= tick
    }
    if (sim.links.some(link => link.mode === 'bridge')) bridgeTick ||= tick
    if (tick === 6000) expect(sim.links).toHaveLength(0)
  }
  expect(ferryTick).toBeGreaterThan(6000)
  expect(firstDelivery).toBeGreaterThan(ferryTick)
  expect(bridgeTick).toBeGreaterThanOrEqual(15000)
  expect(sim.links).toEqual([expect.objectContaining({ from: 'aru', to: 'neya', mode: 'bridge', span: [0, 1, 2] })])
  expect(sim.links[0].trips).toBeGreaterThanOrEqual(3)
  expect(sim.groups.map(group => group.society!.port)).toEqual([0, 2])
  expect(sim.events.find(event => event.kind === 'bridge')?.causeIds).toContain('trade:aru:neya')
})

test('a forecast cuts only the affected walking path and groups retreat to reachable dry ground', () => {
  const map = coast()
  const dry = { ...map, seaLevel: -0.02 }
  const [west, east] = foundSocieties(dry, mild, establish(dry, {}))
  const crossing = { ...west, nextCellId: 1, progress: 0.5, route: [1, 2] }
  const upland = { ...east, nextCellId: 4, progress: 0.5, route: [4] }
  const log = chronicle(300, [])
  const { communities } = evolve([crossing, upland], [], 123, dry, mild, 300, 0, log)
  expect(communities[0].route).not.toContain(1)
  expect(communities[0].progress).toBeLessThan(0.5)
  expect(communities[1].route).toBe(upland.route)
  expect(communities[1].progress).toBeGreaterThan(0.5)
  expect(log.events.some(event => event.kind === 'retreat')).toBe(true)
})

test('weather and depleted food can cause losses, and extinction stops further work', () => {
  const base = coast()
  const map = { ...base, cells: base.cells.map(cell => ({ ...cell, food: 0, freshWater: false })) }
  const storm = { ...mild, temperature: -30, rain: 0, snow: 1 }
  const sim = runner(map, storm)
  for (let tick = 1; tick <= 5000; tick++) sim.step(tick)
  expect(sim.groups.map(group => group.population)).toEqual([0, 0])
  const previous = sim.groups
  sim.step(5001)
  expect(sim.groups[0]).toBe(previous[0])
  expect(sim.events.some(event => event.kind === 'loss')).toBe(true)
  expect(sim.events.some(event => event.kind === 'extinction')).toBe(true)
})

test('a displaced group joins a refuge and ancestry and residents are counted once', () => {
  const map = coast()
  const [west, east] = foundSocieties(map, mild, establish(map, {}))
  const log = chronicle(31, [])
  const refugee = { ...west, cellId: 2, food: 1, task: 'refuge' as const }
  const { communities: [guest, host] } = evolve([refugee, east], [], 123, map, mild, 31, 0, log)
  expect(guest.population).toBe(0)
  expect(guest.society?.mergedInto).toBe('neya')
  expect(host.population).toBe(west.population + east.population)
  expect(host.society?.ancestry).toEqual(['neya', 'aru'])
  expect(log.events.map(event => event.kind)).toContain('merge')
})

test('overlapping bridge projects give the crossing to the pair with more completed voyages', () => {
  const base = coast()
  const map: WorldMap = {
    ...base,
    cells: base.cells.map(cell => ({ ...cell, neighbors: cell.id === 1 ? [0, 2, 3, 4] : [1] })),
    starts: [...base.starts, { tribeId: 'kai', cellId: 3 }, { tribeId: 'siv', cellId: 4 }],
  }
  const groups = foundSocieties(map, mild, establish(map, {})).map(group => ({
    ...group, food: 80,
    society: { ...group.society!, skills: ['boats', 'trade', 'engineering', 'transport'] as const,
      port: group.home, buildings: ['camp', 'port'] as const },
    development: { ...group.development!, materials: 100 },
  }))
  const layouts = [
    { from: 'aru', to: 'neya', path: [0, 1, 2], span: [0, 1, 2], mode: 'ferry', trips: 4 },
    { from: 'kai', to: 'siv', path: [3, 1, 4], span: [3, 1, 4], mode: 'ferry', trips: 7 },
  ] as const
  const log = chronicle(16001, [])
  const { links } = evolve(groups, layouts, 123, map, mild, 16001, 0, log)
  expect(links).toEqual([
    expect.objectContaining({ from: 'aru', to: 'neya', mode: 'ferry', trips: 4 }),
    expect.objectContaining({ from: 'kai', to: 'siv', mode: 'bridge', trips: 7 }),
  ])
  expect(log.events.filter(event => event.kind === 'bridge').map(event => event.participants)).toEqual([['kai', 'siv']])
})

test('the same passage opens as a walking trail, floods into a ferry and becomes a bridge', () => {
  const map = coast()
  const exposed = { ...map, seaLevel: -0.02 }
  const sim = runner(map)
  for (let tick = 1; tick <= 18000; tick++) sim.step(tick, tick < 10000 ? exposed : map)
  const bridge = sim.links.find(link => link.mode === 'bridge')
  expect(bridge?.span).toEqual([0, 1, 2])
  const crossing = sim.events.find(event => event.kind === 'crossing')
  const trade = sim.events.find(event => event.kind === 'trade')
  expect(crossing).toMatchObject({ participants: ['aru', 'neya'], cellId: 1 })
  expect(crossing!.tick).toBeLessThan(10000)
  expect(trade!.tick).toBeGreaterThan(10000)
  expect(sim.events.find(event => event.kind === 'bridge')?.causeIds).toContain(crossing!.id)
})

test('a voyage counts for its own ports only after its cargo reaches the other shore', () => {
  const map = coast()
  const groups = foundSocieties(map, mild, establish(map, {})).map(group => ({
    ...group, food: 80,
    society: { ...group.society!, skills: ['boats', 'trade', 'engineering', 'transport'] as const,
      port: group.home, trips: 50, buildings: ['camp', 'port'] as const },
    development: { ...group.development!, materials: 100 },
  }))
  const ferry = { from: 'aru', to: 'neya', path: [0, 1, 2], span: [0, 1, 2], mode: 'ferry', trips: 2 } as const
  const departing = evolve(groups, [ferry], 123, map, mild, 16080, 0, chronicle(16080, []))
  expect(departing.links[0]).toMatchObject({ mode: 'ferry', trips: 2 })
  expect(departing.communities[0].food).toBeLessThan(80)
  const enRoute = evolve(departing.communities, departing.links, 123, map, mild, 16103, 0, chronicle(16103, []))
  expect(enRoute.links[0]).toMatchObject({ mode: 'ferry', trips: 2 })
  const log = chronicle(16104, [])
  const arrival = evolve(enRoute.communities, enRoute.links, 123, map, mild, 16104, 0, log)
  expect(arrival.links[0]).toMatchObject({ mode: 'ferry', trips: 3 })
  expect(arrival.communities[1].food).toBeGreaterThan(enRoute.communities[1].food + 1)
  const built = evolve(arrival.communities, arrival.links, 123, map, mild, 16105, 0, chronicle(16105, log.events))
  expect(built.links[0]).toMatchObject({ mode: 'bridge', trips: 3 })
})

function cargoOnDetour() {
  const base = coast()
  const heights = [0.02, -0.01, 0.025, 0.04, -0.016, 0.04, 0.04, 0.04, 0.04]
  const edges = [[1, 3], [0, 2], [1, 8], [0, 4], [3, 5], [4, 6], [5, 7], [6, 8], [7, 2]]
  const map: WorldMap = { ...base, seaLevel: -0.02, cells: heights.map((height, id) => ({
    ...base.cells[0], id, height, neighbors: edges[id],
  })) }
  const groups = establish(map, {}).map(group => foundSociety({ ...group, food: 70, stone: 30 }, map, mild))
  const detour = { from: 'aru', to: 'neya', path: [0, 3, 4, 5, 6, 7, 8, 2], span: [], mode: 'trail', trips: 0 } as const
  const links = connect(groups, [detour], map, map, 7080, chronicle(7080, []))
  return { map, groups, detour, links }
}

test('a dry caravan reaches its destination before the connection switches to a new trail', () => {
  const { map, groups, detour, links } = cargoOnDetour()
  const log = chronicle(7200, [])
  const during = connect(groups, links, map, map, 7200, log)
  expect(during).toEqual([detour])
  expect(log.events.find(event => event.kind === 'trade-loss')).toBeUndefined()
  expect(groups[1].food).toBe(70)

  const arrival = connect(groups, during, map, map, 7234, chronicle(7234, log.events))
  expect(arrival[0]).toMatchObject({ path: detour.path, trips: 1 })
  expect(groups[1]).toMatchObject({ food: 73.5, development: { materials: 32 } })
  const following = connect(groups, arrival, map, map, 7380, chronicle(7380, []))
  expect(following[0].path).toEqual([0, 1, 2])
})

test('a forecast preserves a dry shipment and an actual flood stops it without crediting a voyage', () => {
  const { map, groups, detour, links } = cargoOnDetour()
  const flood = { ...map, seaLevel: -0.013 }
  const forecast = connect(groups, links, map, flood, 7200, chronicle(7200, []))
  expect(forecast).toEqual([detour])

  const log = chronicle(7201, [])
  const stopped = connect(groups, forecast, flood, flood, 7201, log)
  expect(stopped[0]).toMatchObject({ path: [0, 1, 2], trips: 0 })
  expect(log.events.map(event => event.kind)).toEqual(['trade-loss'])
  expect(groups[1]).toMatchObject({ food: 70, development: { materials: 30 } })
  expect(groups[0]).toMatchObject({ food: 69.4, development: { materials: 30 } })
  connect(groups, stopped, flood, flood, 7234, chronicle(7234, log.events))
  expect(groups[1].society.trips).toBe(0)
})

function riverWorks() {
  const base = coast()
  const map = { ...base, cells: base.cells.map(cell => {
    if (cell.id === 3) return { ...cell, river: true, downstream: 0, neighbors: [0, 4] }
    if (cell.id === 4) return { ...cell, height: 0.015, neighbors: [2, 3] }
    return cell
  }) }
  const village = foundSociety({ ...establish(map, {})[0], stone: 100 }, map, mild)
  return { map, village: { ...village, society: { ...village.society,
    buildings: ['camp', 'field', 'town'] as const, skills: ['engineering'] as const,
  } } }
}

test('a canal and a later dam share a fixed downstream site and record it in history', () => {
  const { map, village } = riverWorks()
  const log = chronicle(15000, [])
  const canal = build(village, map, 15000, log)
  expect(canal.society).toMatchObject({ buildings: ['camp', 'field', 'town', 'canal'], waterworks: { source: 3, outlet: 0 } })
  expect(log.events.find(event => event.kind === 'build-canal')?.cellId).toBe(3)

  const diverted = { ...map, cells: map.cells.map(cell => cell.id === 3 ? { ...cell, downstream: 4 } : cell) }
  const later = chronicle(15024, log.events)
  const dam = build({ ...canal, society: { ...canal.society, skills: ['engineering', 'power'] } }, diverted, 15024, later)
  expect(dam.society.buildings).toContain('dam')
  expect(dam.society).toMatchObject({ waterworks: { source: 3, outlet: 0 } })
  expect(later.events.find(event => event.kind === 'build-dam')?.cellId).toBe(3)
  const moved = live({ ...dam, cellId: 4, task: 'detour' }, map, map, mild, 15025, () => 0, later)
  expect(moved.society).toMatchObject({ home: 4, buildings: ['camp'] })
  expect(moved.society).not.toMatchObject({ waterworks: expect.anything() })
})

test('a standing canal provides irrigation only while its fixed source is a river', () => {
  const { map, village } = riverWorks()
  const canal = { ...village, society: { ...village.society, buildings: ['camp', 'field', 'canal'] as const,
    waterworks: { source: 3, outlet: 0 },
  } }
  const dry = { ...map, cells: map.cells.map(cell => cell.id === 3 ? { ...cell, river: false } : cell) }
  const log = chronicle(15001, [])
  const irrigated = sustain(canal, map, mild, 15001, log)
  const dormant = sustain(canal, dry, mild, 15001, log)
  const withoutCanal = sustain(village, dry, mild, 15001, log)
  expect(irrigated.food).toBeGreaterThan(dormant.food)
  expect(dormant.food).toBe(withoutCanal.food)
})

test('Eyra delivers the existing caravan before exposing its future bridge corridor to traffic', () => {
  const link = (state: SimState) => state.links?.find(edge => edge.from === 'aru' && edge.to === 'neya')
  const cargo = (state: SimState) => state.communities.find(group => group.tribeId === 'aru')?.development?.cargo?.neya
  const departing = advance(newGame('eyra'), 6840)
  const inFlight = cargo(departing)
  expect(inFlight).toMatchObject({ sender: 'aru', seaborne: false, arrival: 7184 })
  const toroCargo = (state: SimState) => state.communities.find(group => group.tribeId === 'toro')?.development?.cargo?.siv
  const toroLink = (state: SimState) => state.links?.find(edge => edge.from === 'toro' && edge.to === 'siv')
  const beforePlanning = advance(departing, 7019 - departing.tick)
  const planning = advance(beforePlanning, 1)
  const toroTrip = toroCargo(beforePlanning)!
  expect(toroTrip).toBeDefined()
  expect(toroCargo(planning)).toBe(toroTrip)
  const beforeToroArrives = advance(planning, toroTrip.arrival - planning.tick - 1)
  const toroArrival = advance(beforeToroArrives, 1)
  expect(toroCargo(toroArrival)).toBeUndefined()
  expect(toroLink(toroArrival)?.trips).toBe((toroLink(beforeToroArrives)?.trips ?? 0) + 1)
  expect(cargo(planning)).toBe(inFlight)
  expect(link(planning)?.path).toEqual(inFlight!.path)
  const delivery = advance(planning, 7184 - planning.tick)
  expect(cargo(delivery)).toBeUndefined()
  expect(link(delivery)?.trips).toBe((link(planning)?.trips ?? 0) + 1)

  const migration = advance(delivery, 7500 - delivery.tick)
  const modern = advance(migration, 15000 - migration.tick)
  const finished = advance(modern, 18000 - modern.tick)
  const bridge = link(finished)!
  expect(bridge.mode).toBe('bridge')
  expect(link(migration)?.mode).toBe('trail')
  expect(bridge.span.every(id => link(migration)?.path.includes(id)
    && migration.map.cells[id].height > migration.seaLevel)).toBe(true)
  expect(link(modern)).toMatchObject({ mode: 'ferry', span: bridge.span })
  expect(link(modern)!.trips).toBeGreaterThanOrEqual(3)
  const competingFerry = toroLink(finished)
  expect(competingFerry?.mode).toBe('ferry')
  expect(competingFerry!.trips).toBeGreaterThanOrEqual(3)
  expect(finished.links?.filter(edge => edge.mode === 'bridge')).toEqual([bridge])
})

test('a river without a downhill outlet does not anchor a waterwork', () => {
  const { map, village } = riverWorks()
  const blocked = { ...map, cells: map.cells.map(cell => {
    if (cell.id === 0) return { ...cell, river: true, downstream: 3 }
    if (cell.id === 3) return { ...cell, downstream: null }
    return cell
  }) }
  const log = chronicle(15000, [])
  const built = build({ ...village, society: { ...village.society, skills: ['engineering', 'power'] } }, blocked, 15000, log)
  expect(built.society.buildings).not.toContain('canal')
  expect(built.society.buildings).not.toContain('dam')
  expect(built.society.waterworks).toBeUndefined()
})
