import { expect, it } from 'vitest'
import { updateClimate } from '../sim/climate'
import type { ClimateView, Snapshot, Society } from '../sim/protocol'
import { generateWorld } from '../world/generate'
import type { Placement } from './inhabitants'
import { clearSettlementPlants, eveningSources, hasElectricity, makeClimateAtlas, settlementClearings, stormCenters } from './planetWeather'
import { buildTerrain, scale } from './terrain'
import { makeWeatherRivers, weatherRiverReaches } from './weatherRivers'

const world = generateWorld('eyra')
const dry = { temperature: 24, rain: 0.1, snow: 0 }
const wet = { temperature: -11, rain: 0.85, snow: 0.75 }
const weather: ClimateView = { ...dry, ice: 0, regions: [], rivers: [] }

it('updates the regional atlas in place and returns to a global fallback for empty regions', () => {
  const atlas = makeClimateAtlas(world)
  try {
    atlas.update(weather)
    const { data } = atlas.texture.image
    if (!data) throw new Error('Expected a populated climate texture')
    const initialVersion = atlas.texture.version
    expect(Array.from(data.slice(0, 4))).toEqual([26, 0, 183, 0])

    atlas.update({ ...weather, ice: 1 })
    expect(atlas.texture.version).toBe(initialVersion)

    const regions = [{ ...dry, cellId: 0 }, { ...wet, cellId: 1 }]
    atlas.update({ ...weather, regions })
    const rainfall = new Set(Array.from(data).filter((_, i) => i % 4 === 0))
    expect(rainfall).toEqual(new Set([26, 217]))
    expect(data.some((value, i) => i % 4 === 3 && value > 0)).toBe(true)
    expect(atlas.texture.image.data).toBe(data)
    expect(stormCenters(world, [0, 1])).toHaveLength(2)

    atlas.update(weather)
    expect(Array.from(data.slice(0, 4))).toEqual([26, 0, 183, 0])
  } finally {
    atlas.texture.dispose()
  }
})

it('removes a dry branch, connects active neighbors and reuses the terrain surface', () => {
  const source = world.cells.find(cell => cell.river && cell.downstream != null
    && world.cells[cell.downstream].height > 0 && world.cells[cell.downstream].downstream != null)!
  const downstream = world.cells[source.downstream!]
  const ids = [source.id, downstream.id]
  expect(weatherRiverReaches(world, ids)).toContainEqual({ from: source, to: downstream, end: 1 })
  expect(weatherRiverReaches(world, [source.id])).toContainEqual({ from: source, to: downstream, end: 0.54 })
  expect(weatherRiverReaches(world, [-1])).toEqual([])

  const terrain = buildTerrain(world)
  const original = terrain.positions.slice()
  const makeRivers = makeWeatherRivers(world, terrain)
  const both = makeRivers(ids)
  expect(both.positions.length).toBeGreaterThan(makeRivers([source.id]).positions.length)
  expect(both.colors.length).toBe(both.positions.length)
  expect(makeRivers([]).positions.length).toBe(0)
  expect(makeRivers(ids)).toEqual(both)
  expect(terrain.positions).toEqual(original)
})

it('uses the supplied outlet even when the channel IDs have not changed', () => {
  const source = world.cells.find(cell => cell.downstream != null && cell.neighbors.length > 1)!
  const alternate = world.cells[source.neighbors.find(id => id !== source.downstream)!]
  const ids = [source.id]
  expect(weatherRiverReaches(world, ids, [alternate.id])).toEqual([{ from: source, to: alternate, end: 1 }])
  expect(weatherRiverReaches(world, ids, [null])).toEqual([{ from: source, to: null, end: 1 }])
})

it.each([7500, 10003])('matches every simulated river outlet on Eyra at tick %i', tick => {
  const { map, weather } = updateClimate(world, world, tick)
  expect(weather.rivers.length).toBeGreaterThan(0)
  expect(weather.outlets).toHaveLength(weather.rivers.length)

  // A historical frame carries only the snapshot arrays and is rendered on the same initial world.
  const recorded = structuredClone(weather)
  const pairs = weatherRiverReaches(world, recorded.rivers, recorded.outlets)
    .map(({ from, to }) => [from.id, to?.id ?? null])
  expect(pairs).toEqual(weather.rivers.map(id => [id, map.cells[id].downstream]))
})

it('clears at built homes and keeps past clearings and power in recorded frames', () => {
  const starter = world.starts[0]
  const home = world.cells[starter.cellId]
  const next = world.cells.find(cell => cell.direction[2] < -0.5)!
  const samplePlant = (cell: typeof home): Placement => ({
    position: scale(cell.direction, 1 + cell.height), up: cell.direction, yaw: 0, shade: 1, size: 0.02,
  })
  const items = [samplePlant(home), samplePlant(next)]
  const society: Society = {
    home: home.id, ancestry: [starter.tribeId], skills: ['power'], buildings: ['city'], trips: 0,
    generation: 1, endurance: 0.5, adaptation: 0.4,
    local: { ...dry, biome: home.biome, food: home.food, freshWater: home.freshWater },
  }
  const snapshot: Snapshot = {
    tick: 17999, weather, seaLevel: 0, events: [],
    communities: [{
      tribeId: starter.tribeId, cellId: next.id, nextCellId: null, progress: 0, trail: [], route: [],
      boats: false, population: 50, food: 50, mood: '', goal: '', reason: '', society,
    }],
  }
  expect(clearSettlementPlants(items, settlementClearings(world, snapshot))).toEqual([items[1]])
  expect(settlementClearings(world, { ...snapshot, communities: [] })).toEqual([])
  expect(hasElectricity(snapshot)).toBe(false)
  expect(eveningSources(world, snapshot, () => undefined)).toEqual([])
  const harbor = world.cells.find(cell => cell.id !== home.id && cell.height > 0.006
    && cell.neighbors.some(id => world.cells[id].height < -0.003))!
  const litSnapshot: Snapshot = {
    ...snapshot,
    communities: [{
      ...snapshot.communities[0],
      society: { ...society, port: harbor.id, buildings: ['city', 'plant', 'port'] },
    }],
  }
  const sources = eveningSources(world, litSnapshot, () => undefined)
  expect(sources.map(({ intensity }) => intensity)).toEqual([-1, 0.88])
  expect(sources[0].direction).toEqual(home.direction)
  expect(sources[1].direction).not.toEqual(harbor.direction)
  const past = { ...snapshot, tick: 18000, communities: [], events: [{
    id: 'build-plant:aru', kind: 'build-plant', cellId: home.id, participants: [starter.tribeId], tick: 17999,
    causeIds: [], title: '', reason: '',
  }] }
  expect(hasElectricity(past)).toBe(true)

  const abandoned = { ...past, events: [{ ...past.events[0], kind: 'build-city' }] }
  expect(clearSettlementPlants(items, settlementClearings(world, abandoned))).toEqual([items[1]])
})
