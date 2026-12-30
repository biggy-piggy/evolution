import { Vector3 } from 'three'
import { expect, it } from 'vitest'
import type { ClimateView, Community, Connection, Snapshot } from '../sim/protocol'
import type { WorldMap } from '../world/types'
import { buildCityConnections, cityLinks, linkLayoutKey } from './cityConnections'
import { trafficPose } from './CityTraffic'
import { buildCitySites, siteLayoutKey } from './citySites'
import { inhabitantStyle } from './Generations'
import { scale, unit, type Terrain, type Vec3 } from './terrain'

const directions: readonly Vec3[] = [
  unit([-0.10, 0, 1]), [0, 0, 1], unit([0.11, 0, 1]), unit([-0.16, 0, 1]), unit([-0.10, 0.075, 1]),
]
const heights = [0.026, -0.015, 0.018, 0.03, 0.018]
const world: WorldMap = {
  seed: 'city-geometry-fixture', seaLevel: 0, generatorVersion: 2, faces: [], starts: [], usedFallback: false,
  cells: directions.map((direction, id) => ({
    id, direction, height: heights[id], moisture: 0.5, biome: heights[id] > 0 ? 'grass' : 'shallow',
    freshWater: id === 0, food: 1, neighbors: [[1, 3, 4], [0, 2], [1], [0], [0]][id],
    downstream: id === 0 ? 4 : null,
  })),
}

const sample: Terrain['sample'] = direction => {
  const height = direction[0] < -0.034 || direction[0] > 0.045 ? 0.025 : -0.014
  return { position: scale(direction, 1 + height), normal: direction, height }
}

const weather: ClimateView = { temperature: 18, rain: 0.3, snow: 0, ice: 0, rivers: [0], regions: [] }
const aru: Community = {
  tribeId: 'aru', cellId: 0, nextCellId: null, progress: 0, trail: [], route: [], boats: false,
  population: 68, food: 44, mood: '', goal: '', reason: '',
  society: { home: 0, skills: ['tools', 'shelter', 'engineering', 'transport'], buildings: ['camp'],
    generation: 1, endurance: 0.3, adaptation: 0.15, ancestry: ['aru'], trips: 0,
    local: { temperature: 18, rain: 0.3, snow: 0, biome: 'grass', freshWater: true, food: 1 } },
}
const base: Snapshot = { tick: 0, seaLevel: 0, weather, events: [], communities: [aru] }
const bridge: Connection = { from: 'aru', to: 'neya', path: [3, 0, 1, 2], span: [0, 1, 2], mode: 'bridge', trips: 3 }

it('keeps early wildlife and stable sites across substeps and tide changes', () => {
  const early = buildCitySites(world, sample, base)
  expect(early.sites[0].animals.length).toBeGreaterThan(0)
  expect(early.sites[0].wild).toBe(true)
  expect(early.geo.parts.get('hearth')).toHaveLength(1)
  const later = { ...base, tick: 22, seaLevel: -0.004 }
  expect(siteLayoutKey(world, later)).toBe(siteLayoutKey(world, base))
  const repeat = buildCitySites(world, sample, later)
  expect(repeat.sites).toEqual(early.sites)
  expect(repeat.geo.parts).toEqual(early.geo.parts)
  expect(buildCitySites(world, sample, { ...base, communities: [{ ...aru, population: 0 }] }).sites).toEqual([])
})

it('keeps a built canal and dam in place through a drought or a change in river direction', () => {
  const snapshot: Snapshot = { ...base, tick: 18000, weather: { ...weather, outlets: [4] }, communities: [{
    ...aru, society: { ...aru.society!, buildings: ['canal', 'dam'], waterworks: { source: 0, outlet: 4 } },
  }] }
  const redirect = { ...snapshot, weather: { ...weather, outlets: [3] } }
  const drought = { ...snapshot, weather: { ...weather, rivers: [], outlets: [] } }
  const layout = (state: Snapshot) => buildCitySites(world, sample, state).geo.parts
  const wet = layout(snapshot)
  expect(wet.get('lamp')).toHaveLength(5)
  expect(wet.get('box')!.some(part => part.tint === 0x298f9e)).toBe(true)
  for (const dry of [redirect, drought]) {
    expect(siteLayoutKey(world, dry)).not.toBe(siteLayoutKey(world, snapshot))
    const dryParts = layout(dry)
    expect(dryParts.get('lamp')).toEqual(wet.get('lamp'))
    expect(dryParts.get('box')!.map(part => part.matrix)).toEqual(wet.get('box')!.map(part => part.matrix))
    expect(dryParts.get('box')!.some(part => part.tint === 0x298f9e)).toBe(false)
    expect(dryParts.get('box')!.some(part => part.tint === 0x8c7661)).toBe(true)
  }

  const rebuilt: Snapshot = { ...snapshot, communities: [{
    ...snapshot.communities[0], society: { ...snapshot.communities[0].society!, waterworks: { source: 0, outlet: 3 } },
  }] }
  expect(siteLayoutKey(world, rebuilt)).not.toBe(siteLayoutKey(world, snapshot))
  expect(layout(rebuilt).get('lamp')).toHaveLength(5)
  expect(layout(rebuilt).get('lamp')).not.toEqual(wet.get('lamp'))
  expect(layout({ ...snapshot, communities: [aru] }).get('lamp')).toBeUndefined()
})

it('clears the road corridor and replaces a town hearth with a varied city skyline', () => {
  const snapshot: Snapshot = { ...base, tick: 18000, links: [bridge], communities: [{
    ...aru, society: { ...aru.society!, buildings: ['camp', 'hut', 'hearth', 'town', 'city', 'field', 'pasture'] },
  }] }
  const { geo, sites } = buildCitySites(world, sample, snapshot)
  expect(geo.parts.has('hearth')).toBe(false)
  expect(geo.parts.has('flame')).toBe(false)
  expect(geo.parts.get('shadow')!.length).toBeGreaterThan(10)
  const facades = geo.parts.get('panel')!
  expect(facades.length).toBeGreaterThan(32)
  expect(new Set(facades.map(panel => new Vector3().setFromMatrixColumn(panel.matrix, 1).length().toFixed(3))).size)
    .toBeGreaterThan(6)
  for (const panel of facades) {
    const center = new Vector3().setFromMatrixPosition(panel.matrix).normalize()
    expect(Math.abs(center.y)).toBeGreaterThan(0.005)
  }
  expect(sites[0].wild).toBe(false)
  const farm = buildCitySites(world, sample, { ...base, tick: 10000, communities: [{
    ...aru, society: { ...aru.society!, buildings: ['hut', 'village', 'field', 'pasture'] },
  }] })
  expect(farm.geo.positions.length).toBeGreaterThan(100)
})

it('puts gold cables only on a real bridge span and sends ships along a water route', () => {
  const snapshot = { ...base, links: [bridge] }
  const links = cityLinks(snapshot)
  const rebuilt = cityLinks({ ...snapshot, links: [{ ...bridge, trips: 5 }] })
  expect(linkLayoutKey(snapshot, links)).toBe(linkLayoutKey({ ...snapshot, tick: 18000 }, rebuilt))
  const built = buildCityConnections(world, sample, links, world.seaLevel)
  expect(built.geo.parts.get('cable')!.length).toBeGreaterThan(10)
  const crossing = built.traffic.find(lane => lane.points[0].x < 0 && lane.points.at(-1)!.x > 0)!
  expect(crossing.kind).toBe('car')
  expect(crossing.points.every(p => p.length() > 1)).toBe(true)
  expect(new Vector3(...directions[0]).angleTo(crossing.points[0])).toBeLessThan(1e-6)
  expect(new Vector3(...directions[2]).angleTo(crossing.points.at(-1)!)).toBeLessThan(1e-6)

  const ferry = cityLinks({ ...base, links: [{ ...bridge, mode: 'ferry' }] })
  const sailing = buildCityConnections(world, sample, ferry, world.seaLevel)
  expect(sailing.geo.parts.has('cable')).toBe(false)
  const lane = sailing.traffic.find(item => item.kind === 'ship')!
  expect(lane.points.every(p => sample(p.toArray() as Vec3, 1)!.height < 0)).toBe(true)
  const first = new Vector3(), second = new Vector3(), heading = new Vector3()
  trafficPose(lane, 0, 0, first, heading)
  trafficPose(lane, 0.01, 0, second, heading)
  expect(first.distanceTo(second)).toBeGreaterThan(0)
  expect(first.distanceTo(second)).toBeLessThan(0.001)
})

it('changes posture, gait and costume across the six eras', () => {
  const people = [0, 3000, 6000, 9000, 12000, 18000].map(tick => inhabitantStyle(aru, tick))
  expect(people.map(person => person.era)).toEqual([0, 1, 2, 3, 4, 5])
  expect(people[1].coat).toBe(true)
  expect(people[2].staff).toBe(true)
  expect(people[5].overalls).toBe(true)
  expect(people[5].upright).toBeGreaterThan(people[0].upright)
  expect(people[5].cadence).toBeGreaterThan(people[0].cadence)
  expect(people[5].swing).toBeLessThan(people[0].swing)
})

it('shows only water traffic on a ferry until both traders have ports at its landings', () => {
  const ferry: Connection = { ...bridge, mode: 'ferry', trips: 0 }
  const port = (group: Community, landing: number, trading = true): Community => ({
    ...group, society: { ...group.society!, skills: trading ? ['boats', 'trade'] : ['boats'], buildings: ['port'], port: landing },
  })
  const east: Community = { ...aru, tribeId: 'neya', cellId: 2, society: { ...aru.society!, home: 2, skills: ['boats'] } }
  const west: Community = { ...aru, society: { ...aru.society!, home: 3, skills: ['boats'] } }
  const early: Snapshot = { ...base, tick: 7500, links: [ferry], communities: [west, east] }
  const bothPorts = [port(west, 0), port(east, 2)]
  const layout = (snapshot: Snapshot) => buildCityConnections(world, sample, cityLinks(snapshot), world.seaLevel)
  for (const communities of [early.communities, [port(west, 0), east], [port(west, 4), port(east, 2)],
    [port(west, 0, false), port(east, 2)]]) {
    const { geo, traffic } = layout({ ...early, communities })
    expect(geo.positions).toHaveLength(0)
    expect(traffic.map(lane => lane.kind)).toEqual(['sail'])
  }
  const trade = { ...early, communities: bothPorts }
  const { geo, traffic } = layout(trade)
  expect(geo.positions.length).toBeGreaterThan(0)
  expect(traffic.map(lane => lane.kind)).toEqual(expect.arrayContaining(['sail', 'wagon']))
  expect(linkLayoutKey(early, cityLinks(early))).not.toBe(linkLayoutKey(trade, cityLinks(trade)))

  const road: Connection = { ...bridge, path: [3, 0], span: [], mode: 'road' }
  const land = layout({ ...early, links: [ferry, road] })
  expect(land.geo.positions.length).toBeGreaterThan(0)
  expect(land.traffic.map(lane => lane.kind)).toEqual(expect.arrayContaining(['sail', 'wagon']))
})

it('relocates the pier when its crossing becomes a bridge despite an unchanged path', () => {
  const ferry: Connection = { ...bridge, mode: 'ferry' }
  const settlement = { ...aru.society!, buildings: ['port'] as const, skills: ['boats', 'trade'] as const }
  const snapshot: Snapshot = { ...base, links: [ferry], communities: [
    { ...aru, society: { ...settlement, port: 0 } },
    { ...aru, tribeId: 'neya', cellId: 2, society: { ...settlement, home: 2, port: 2 } },
  ] }
  const bridged = { ...snapshot, links: [bridge] }
  const layoutKey = siteLayoutKey(world, snapshot)
  expect(siteLayoutKey(world, bridged)).not.toBe(layoutKey)
  // Keep the trading ports valid while moving an intermediate part of the span.
  expect(siteLayoutKey(world, { ...snapshot, links: [{ ...ferry, span: [0, 4, 1, 2] }] })).not.toBe(layoutKey)
  expect(siteLayoutKey(world, { ...snapshot, links: [{ ...ferry, trips: 8 }] })).toBe(layoutKey)

  const moored = (state: Snapshot) => buildCitySites(world, sample, state).geo.parts.get('moored')
  expect(moored(snapshot)).toHaveLength(4)
  expect(moored(bridged)).toHaveLength(4)
  expect(moored(bridged)).not.toEqual(moored(snapshot))
})
