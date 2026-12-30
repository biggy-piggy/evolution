import { Box3, Matrix4, Ray, Vector3 } from 'three'
import { expect, it } from 'vitest'
import { crossingBanks, eyra } from '../../tests/fixtures/eyra'
import type { Automation, Crisis, Snapshot, StoryEvent } from '../sim/protocol'
import { advance, newGame, snapshotOf } from '../sim/engine'
import { waterRoute } from '../sim/route'
import { archiveSnapshot } from '../ui/historyView'
import type { WorldMap } from '../world/types'
import { createConsequenceFocus } from './Camera'
import { trafficPose } from './CityTraffic'
import { buildCityConnections, cityLinks, linkLayoutKey } from './cityConnections'
import { ferrySignals } from './cityModels'
import { buildCitySites, siteLayoutKey } from './citySites'
import { eveningSources, hasElectricity } from './planetWeather'
import { buildTerrain, scale, unit, type Terrain, type Vec3 } from './terrain'

const directions: readonly Vec3[] = [unit([-0.10, 0, 1]), [0, 0, 1], unit([0.11, 0, 1]), unit([-0.16, 0, 1])]
const heights = [0.026, -0.015, 0.018, 0.03]
const world: WorldMap = {
  seed: 'consequence-scene', seaLevel: 0, generatorVersion: 2, faces: [], starts: [], usedFallback: false,
  cells: directions.map((direction, id) => ({
    id, direction, height: heights[id], moisture: 0.5, biome: heights[id] > 0 ? 'grass' : 'shallow',
    freshWater: false, food: 1, neighbors: [[1, 3], [0, 2], [1], [0]][id], downstream: null,
  })),
}
const sample: Terrain['sample'] = direction => {
  const height = direction[0] < -0.034 || direction[0] > 0.045 ? 0.025 : -0.014
  return { position: scale(direction, 1 + height), normal: direction, height }
}

const weather = { temperature: 18, rain: 0.3, snow: 0, ice: 0, rivers: [], regions: [] }
const base: Snapshot = {
  tick: 17399, seaLevel: 0, weather, events: [],
  communities: (['aru', 'neya'] as const).map((tribeId, i) => ({
    tribeId, cellId: i * 2, nextCellId: null, progress: 0, trail: [], route: [], boats: false,
    population: 800, food: 100, mood: '', goal: '', reason: '',
    society: {
      home: i * 2, port: i * 2, ancestry: [tribeId], skills: ['transport', 'power'],
      buildings: i === 0 ? ['city', 'plant', 'port'] : ['city', 'port'],
      generation: 1, endurance: 0.3, adaptation: 0.15, trips: 0,
      local: { ...weather, biome: 'grass', freshWater: false, food: 1 },
    },
  })),
  links: [{ from: 'aru', to: 'neya', path: [3, 0, 1, 2], span: [0, 1, 2], mode: 'bridge', trips: 3 }],
}
const uprising: Automation = {
  cities: [{ tribeId: 'aru', level: 'city', forecasts: 0 }],
  checked: true, uprising: true, blackout: ['aru'], eventId: 'uprising:aru:17400',
}
const crisis: Crisis = {
  kind: 'damBreak', phase: 'impact', eventId: 'break:aru:17400', tribeId: 'aru', cellId: 0,
  cells: [0], startedAt: 17400, until: 17410, blackout: true,
}
const event = (id: string, tick: number, causeIds: readonly string[] = []): StoryEvent => ({
  id, tick, kind: 'fixture', participants: ['aru'], cellId: 0, causeIds, title: '', reason: '',
})

it.each([{ crises: [crisis] }, { automation: uprising }])('cuts windows, lamps and coastal reflections in the affected city and restores them', consequence => {
  const outage = { ...base, ...consequence }
  const repaired = {
    ...base, tick: 17500, crises: [{ ...crisis, phase: 'trace' as const }],
    automation: { ...uprising, blackout: [], response: 'restored' as const },
  }
  expect(siteLayoutKey(world, outage)).not.toBe(siteLayoutKey(world, base))
  expect(siteLayoutKey(world, repaired)).toBe(siteLayoutKey(world, base))
  const lit = buildCitySites(world, sample, base).geo.parts
  const dark = buildCitySites(world, sample, outage).geo.parts
  expect(dark.get('panel')!.length).toBeLessThan(lit.get('panel')!.length)
  expect(dark.get('panel-dark')!.length + dark.get('panel')!.length).toBe(lit.get('panel')!.length)
  expect(dark.get('halo')!.length).toBeLessThan(lit.get('halo')!.length)
  expect(dark.get('lamp')!.length).toBeLessThan(lit.get('lamp')!.length)
  expect(dark.get('box')).toEqual(lit.get('box'))
  expect(buildCitySites(world, sample, repaired).geo.parts).toEqual(lit)
  const survivingSources = eveningSources(world, outage, sample)
  expect(survivingSources).toHaveLength(1)
  expect(survivingSources[0].direction[0]).toBeGreaterThan(0)
  expect(survivingSources[0].intensity).toBeGreaterThan(0)
  expect(eveningSources(world, repaired, sample)).toEqual(eveningSources(world, base, sample))
})

it('keeps the neighboring city of the same tribe lit during an addressed blackout', () => {
  const [west, east] = base.communities
  const [bridge] = base.links!
  const neighbor = { ...west, cellId: 3, society: { ...west.society!, home: 3, port: undefined } }
  const communities = [neighbor, west, east]
  const links = [
    { ...bridge, path: [0, 1, 2], closed: true },
    { ...bridge, path: [3, 1, 2], span: [3, 1, 2] },
  ]
  const check = { ...event(uprising.eventId!, 17400), kind: 'automation-check', cellId: 1 }
  const addressed: Snapshot = {
    ...base, tick: 17400, communities, links, events: [check],
    automation: { ...uprising, cities: [{ ...uprising.cities[0], home: 0 }] },
  }
  const legacy = { ...addressed, automation: uprising }
  const unpowered = (snapshot: Snapshot) => buildCitySites(world, sample, snapshot).geo.parts.get('panel-dark')?.length ?? 0
  expect(siteLayoutKey(world, addressed)).not.toBe(siteLayoutKey(world, legacy))
  expect(unpowered(addressed)).toBeGreaterThan(0)
  expect(unpowered(addressed)).toBeLessThan(unpowered(legacy))
  const cityLights = (snapshot: Snapshot) => eveningSources(world, { ...snapshot, links: [] }, sample)
  expect(cityLights(addressed)).toContainEqual({ direction: directions[3], intensity: -1 })
  expect(eveningSources(world, addressed, sample).filter(source => source.intensity === 0.93)).toHaveLength(2)
  expect(cityLinks(addressed).map(link => link.dark)).toEqual([true, false])
  expect(createConsequenceFocus(base).update({ ...addressed, links: [{ ...links[1], closed: true }] }, false))
    .toMatchObject({ tribeId: 'aru', home: 0, cellId: 0 })
  expect(createConsequenceFocus(base).update(addressed, false)).toMatchObject({ cellId: 1, framing: 'bridge' })

  const regional = { ...addressed, automation: undefined, crises: [{ ...crisis, home: 0 }] }
  expect(cityLights(regional)).toContainEqual({ direction: directions[3], intensity: -1 })
  expect(cityLinks(regional).map(link => link.dark)).toEqual([true, false])
  const bothSides: Snapshot = { ...regional, crises: [{ ...crisis, home: 0, other: 'neya', otherHome: 2 }] }
  expect(cityLinks(bothSides).map(link => link.dark)).toEqual([true, true])
  expect(createConsequenceFocus(base).update(regional, false)).toMatchObject({ tribeId: 'aru', home: 0 })
  expect(cityLinks(legacy).map(link => link.dark)).toEqual([true, true])
  expect(cityLights(legacy)).not.toContainEqual({ direction: directions[3], intensity: -1 })
})

it('removes evening power when the only nuclear station stops', () => {
  const [west, east] = base.communities
  const state: Snapshot = {
    ...base, communities: [{ ...west, society: { ...west.society!, buildings: ['city', 'port'], nuclear: 'stopped' } }, east],
    events: [{ ...event('built', 17200), kind: 'nuclear-opened' }],
  }
  expect(hasElectricity(state)).toBe(false)
  expect(eveningSources(world, state, sample)).toEqual([])
})

it('restores conventional power after an accident even while the reactor stays stopped', () => {
  const [west, east] = base.communities
  const stopped: Snapshot = {
    ...base, communities: [{ ...west, society: { ...west.society!, nuclear: 'stopped' } }, east],
    crises: [{ ...crisis, kind: 'plantAccident' }],
  }
  const restored = { ...stopped, crises: [{ ...crisis, kind: 'plantAccident' as const, phase: 'trace' as const, blackout: false }] }
  const parts = (snapshot: Snapshot) => buildCitySites(world, sample, snapshot).geo.parts
  expect(parts(stopped).has('panel-dark')).toBe(true)
  expect(parts(restored)).toEqual(parts(base))
  expect(hasElectricity(restored)).toBe(true)
  expect(eveningSources(world, restored, sample)).toEqual(eveningSources(world, base, sample))
})

it('keeps the deck, cuts its lights and traffic, and moves a ferry on the water until repair', () => {
  const [bridge] = base.links!
  const closed = { ...base, automation: uprising, links: [{ ...bridge, closed: true }] }
  const ferry = { ...closed, links: [{ ...bridge, closed: true, ferryActive: true }] }
  const layout = (snapshot: Snapshot) => buildCityConnections(world, sample, cityLinks(snapshot), world.seaLevel)
  expect(linkLayoutKey(closed, cityLinks(closed))).not.toBe(linkLayoutKey(ferry, cityLinks(ferry)))
  expect(layout(closed).traffic).toEqual([])
  expect(layout(closed).geo.parts.get('cable')).toBeUndefined()
  expect(layout(closed).geo.parts.get('cable-dark')).toHaveLength(layout(base).geo.parts.get('cable')!.length)
  const [lane] = layout(ferry).traffic
  expect(layout(ferry).traffic.map(({ kind }) => kind)).toEqual(['ferry'])
  expect(lane.vehicles).toBe(1)
  expect(lane.points[0].distanceTo(lane.points.at(-1)!)).toBeGreaterThan(0.025)
  expect(lane.points.every(point => sample(point.toArray() as Vec3, 1)!.height < 0)).toBe(true)
  const start = new Vector3(), next = new Vector3(), forward = new Vector3()
  trafficPose(lane, 0, 0, start, forward)
  trafficPose(lane, 1, 0, next, forward)
  expect(start.distanceTo(next)).toBeGreaterThan(0)
  const repaired = layout({ ...base, tick: 17500, links: [{ ...bridge, closed: false, ferryActive: false }] })
  expect(repaired.traffic).toEqual(layout(base).traffic)
  expect(repaired.geo.parts).toEqual(layout(base).geo.parts)
})

it('uses the recorded outage and closed bridge when viewing an archived place', () => {
  const [bridge] = base.links!
  const archived = archiveSnapshot({
    tick: 17401, seaLevel: 0, weather, events: [], communities: base.communities,
    automation: uprising, links: [{ ...bridge, closed: true }],
  }, [])
  expect(siteLayoutKey(world, archived)).not.toBe(siteLayoutKey(world, base))
  expect(buildCityConnections(world, sample, cityLinks(archived), archived.seaLevel).traffic).toEqual([])
  expect(eveningSources(world, archived, sample)).toEqual(eveningSources(world, { ...base, automation: uprising }, sample))
})

it('finds a continuous replacement ferry at the actual Eyra crossing', () => {
  const { map } = eyra(80)
  const span = waterRoute(map, ...crossingBanks)!
  expect(span.length).toBeGreaterThan(2)
  const [bridge] = base.links!
  const communities = base.communities.map((group, i) => ({
    ...group, cellId: crossingBanks[i], society: { ...group.society!, home: crossingBanks[i], port: crossingBanks[i] },
  }))
  const snapshot = { ...base, seaLevel: map.seaLevel, automation: uprising, communities,
    links: [{ ...bridge, path: span, span, closed: true, ferryActive: true }] }
  const terrain = buildTerrain(map)
  const layout = (state: Snapshot) => buildCityConnections(map, terrain.sample, cityLinks(state), map.seaLevel)
  const { traffic } = layout(snapshot)
  expect(traffic.map(lane => lane.kind)).toEqual(['ferry'])
  const [lane] = traffic
  const docks = buildCitySites(map, terrain.sample, snapshot).geo.parts.get('box')!
    .filter(part => part.tint === 0x9e836c).map(part => new Vector3().setFromMatrixPosition(part.matrix).normalize())
  expect(docks).toHaveLength(2)
  expect(lane.points[0].distanceTo(docks[0])).toBeLessThan(0.025)
  expect(lane.points.at(-1)!.distanceTo(docks[1])).toBeLessThan(0.025)
})

it('keeps the replacement ferry in the water when the channel has no room for a detour', () => {
  const narrow: Terrain['sample'] = direction => {
    const height = Math.abs(direction[1]) < 0.004 ? sample(direction, 1)!.height : 0.025
    return { position: scale(direction, 1 + height), normal: direction, height }
  }
  const [bridge] = base.links!
  const snapshot = { ...base, links: [{ ...bridge, closed: true, ferryActive: true }] }
  const { traffic } = buildCityConnections(world, narrow, cityLinks(snapshot), world.seaLevel)
  expect(traffic.map(lane => lane.kind)).toEqual(['ferry'])
  expect(traffic[0].points.every(point => Math.abs(point.y) < 0.004)).toBe(true)
})

it('draws one moving, signaled replacement ferry in the final world 9 archive', { timeout: 20000 }, () => {
  const initial = newGame('9')
  const before = advance(initial, 17399)
  const decision = advance(before, 1)
  const check = decision.events.find(item => item.kind === 'automation-check')
  expect(check).toBeDefined()
  expect(createConsequenceFocus(snapshotOf(before)).update(snapshotOf(decision), false))
    .toMatchObject({ cellId: check!.cellId, framing: 'bridge' })
  const finished = snapshotOf(advance(decision, 600))
  const bridges = finished.links?.filter(link => link.mode === 'bridge' && link.closed) ?? []
  expect(bridges).toHaveLength(2)
  expect(bridges.filter(link => link.ferryActive)).toHaveLength(1)
  const terrain = buildTerrain(initial.map)
  const recorded = finished.history?.find(frame => frame.tick === finished.tick)
  expect(recorded).toBeDefined()
  const archived = archiveSnapshot(recorded!, finished.events)
  const layout = buildCityConnections(initial.map, terrain.sample, cityLinks(archived), archived.seaLevel)
  const ferries = layout.traffic.filter(lane => lane.kind === 'ferry')
  expect(ferries).toHaveLength(1)
  for (const bridge of bridges) {
    const links = archived.links?.filter(link => link.from === bridge.from && link.to === bridge.to && link.mode === 'bridge')
    const { traffic, geo } = buildCityConnections(initial.map, terrain.sample, cityLinks({ ...archived, links }), archived.seaLevel)
    if (bridge.ferryActive) {
      expect(traffic.map(lane => lane.kind)).toEqual(['ferry'])
      const [lane] = ferries
      const start = new Vector3(), next = new Vector3(), heading = new Vector3()
      trafficPose(lane, 0, 0, start, heading)
      trafficPose(lane, 1, 0, next, heading)
      expect(start.distanceTo(next)).toBeGreaterThan(0.01)
      const { cellId } = finished.events.find(item => item.kind === 'automation-ferry')!
      const camera = archiveBridgeCamera(initial.map, cellId)
      const inverseDeck = geo.parts.get('box')!.filter(part => part.tint === 0x7c7370)
        .map(part => new Matrix4().copy(part.matrix).invert())
      expect(inverseDeck.length).toBeGreaterThan(0)
      for (const time of [0, 0.5, 1]) {
        trafficPose(lane, time, 0, next, heading)
        const hull = next.setLength(1 + archived.seaLevel + 0.005)
        for (const along of [-0.012, 0, 0.012]) {
          expect(behindDeck(camera, hull.clone().addScaledVector(heading, along), inverseDeck)).toBe(false)
        }
      }
      const nearby = [...new Set(bridge.span.flatMap(id => [id, ...initial.map.cells[id].neighbors]))]
      for (let i = 1; i < lane.points.length; i++) {
        const start = lane.points[i - 1], end = lane.points[i]
        const steps = Math.ceil(start.distanceTo(end) / 0.002)
        for (let step = 0; step <= steps; step++) {
          const direction = start.clone().lerp(end, step / steps).normalize().toArray() as Vec3
          const ground = nearby.map(id => terrain.sample(direction, id)).find(result => result !== undefined)
          expect(ground?.height).toBeLessThan(archived.seaLevel)
        }
      }
    } else {
      expect(traffic).toEqual([])
    }
  }
  const { color, position } = ferrySignals
  expect(position.length).toBeGreaterThan(0)
  for (let i = 0; i < color.length; i += 3) {
    expect(color[i]).toBeGreaterThan(color[i + 1])
    expect(color[i + 1]).toBeGreaterThan(color[i + 2])
  }
})

function archiveBridgeCamera(map: WorldMap, cellId: number) {
  const place = map.cells[cellId]
  const normal = new Vector3(...place.direction)
  const up = new Vector3(0, 1, 0)
  const east = up.clone().cross(normal).normalize()
  const north = normal.clone().cross(east).normalize()
  const ground = normal.clone().setLength(1 + Math.max(place.height, map.seaLevel))
  const position = ground.clone().addScaledVector(normal, 0.19).addScaledVector(east, -0.03).addScaledVector(north, -0.27)
  const minimumRadius = 1.08 + Math.max(map.seaLevel, ...map.cells.map(cell => cell.height))
  if (position.length() < minimumRadius) position.setLength(minimumRadius)
  const axis = position.clone().sub(ground).normalize()
  const aim = ground.clone().addScaledVector(up.projectOnPlane(axis).normalize(),
    -0.07 * position.distanceTo(ground) * Math.tan(Math.PI / 10))
  return position.sub(aim).multiplyScalar(1.85).add(aim)
}

function behindDeck(camera: Vector3, point: Vector3, inverseDeck: readonly Matrix4[]) {
  const bounds = new Box3(new Vector3(-0.5, -0.5, -0.5), new Vector3(0.5, 0.5, 0.5))
  return inverseDeck.some(inverse => {
    const origin = camera.clone().applyMatrix4(inverse)
    const local = point.clone().applyMatrix4(inverse)
    const ray = new Ray(origin, local.clone().sub(origin).normalize())
    const hit = ray.intersectBox(bounds, new Vector3())
    return hit !== null && origin.distanceToSquared(hit) < origin.distanceToSquared(local)
  })
}

it('keeps the roads in place and leaves other connections available during an embargo', () => {
  const [bridge] = base.links!
  const road = { ...bridge, from: 'aru' as const, to: 'toro' as const, mode: 'road' as const, span: [], path: [3, 0] }
  for (const links of [[road, { ...bridge, closed: true }], [{ ...bridge, closed: true }, road]]) {
    const { traffic } = buildCityConnections(world, sample, cityLinks({ ...base, links }), world.seaLevel)
    expect(traffic).toHaveLength(1)
    expect(traffic[0].points.every(point => point.x < -0.10)).toBe(true)
  }
  const closedRoad = buildCityConnections(world, sample, cityLinks({ ...base, links: [{ ...road, closed: true }] }), world.seaLevel)
  expect(closedRoad.traffic).toHaveLength(0)
  expect(closedRoad.geo.positions.length).toBeGreaterThan(0)
})

it.each(['damBreak', 'war'] as const)('follows victims of %s up to the first linked decision', kind => {
  const focus = createConsequenceFocus(base)
  const active = { ...base, tick: 17400, crises: [{ ...crisis, kind }], events: [event(crisis.eventId, 17400)] }
  expect(focus.update(active, false)).toMatchObject({ tribeId: 'aru', cellId: 0 })
  const unrelated = { ...active, tick: 17401, events: [...active.events, event('unrelated', 17401)] }
  expect(focus.update(unrelated, false)).toMatchObject({ tribeId: 'aru' })
  const help = { ...event('help', 17402, [crisis.eventId]), kind: 'rescue' }
  const response = { ...unrelated, tick: 17402, events: [...unrelated.events, help] }
  expect(focus.update(response, false)).toBeUndefined()
  expect(focus.update({ ...response, tick: 17403 }, false)).toBeUndefined()
})

it('honors manual and archive suppression, and skips uprising after a large time jump', () => {
  const check = { ...event(uprising.eventId!, 17400), kind: 'automation-check' }
  const rise = { ...base, tick: 17400, automation: uprising, events: [check] }
  const focus = createConsequenceFocus(base)
  expect(focus.update(rise, false)).toMatchObject({ tribeId: 'aru', cellId: 0 })
  expect(focus.update({ ...rise, tick: 17401, automation: { ...uprising, response: 'ferry' } }, false)).toBeUndefined()
  expect(createConsequenceFocus(base).update({ ...rise, tick: 17500 }, false)).toBeUndefined()
  expect(createConsequenceFocus(rise).update(rise, false)).toBeUndefined()
  const suppressed = createConsequenceFocus(base)
  expect(suppressed.update(rise, true)).toBeUndefined()
  expect(suppressed.update({ ...rise, tick: 17401 }, false)).toBeUndefined()
  const manual = createConsequenceFocus(base)
  expect(manual.update(rise, false)).toBeDefined()
  expect(manual.update(rise, true)).toBeUndefined()
})

it('frames the captured bridge at the check event and falls back to the city without a bridge', () => {
  const [bridge] = base.links!
  const check = { ...event(uprising.eventId!, 17400), kind: 'automation-check', cellId: bridge.span[1] }
  const rise = { ...base, tick: 17400, automation: uprising, events: [check], links: [{ ...bridge, closed: true }] }
  expect(createConsequenceFocus(base).update(rise, false)).toMatchObject({ cellId: 1, framing: 'bridge' })
  expect(createConsequenceFocus(base).update(rise, true)).toBeUndefined()
  const fallback = createConsequenceFocus(base).update({ ...rise, links: [bridge] }, false)
  expect(fallback).toMatchObject({ cellId: 0, tribeId: 'aru' })
  expect(fallback?.framing).toBeUndefined()
})

it('keeps uprising bridge focus consistent for split vs batch with linked trade losses', () => {
  const [bridge] = base.links!
  const check = { ...event(uprising.eventId!, 17400), kind: 'automation-check', cellId: bridge.span[1] }
  const loss = { ...event('stopped cargo', 17400, [check.id]), kind: 'trade-loss' }
  const rise = { ...base, tick: 17400, automation: uprising, events: [check, loss], links: [{ ...bridge, closed: true }] }
  const laterLoss = { ...event('more stopped cargo', 17401, [check.id]), kind: 'trade-loss' }
  const after = { ...rise, tick: 17401, events: [...rise.events, laterLoss] }
  const split = createConsequenceFocus(base)
  const batch = createConsequenceFocus(base)
  const bridgeFocus = split.update(rise, false)
  expect(bridgeFocus).toMatchObject({ cellId: 1, framing: 'bridge' })
  expect(split.update(after, false)).toEqual(bridgeFocus)
  expect(batch.update(after, false)).toEqual(bridgeFocus)

  const decision = { ...event('response', 17402, [check.id]), kind: 'automation-response' }
  const responded = { ...after, tick: 17402, events: [...after.events, decision],
    automation: { ...uprising, eventId: decision.id } }
  expect(split.update(responded, false)).toBeUndefined()
  expect(batch.update(responded, false)).toBeUndefined()
  expect(createConsequenceFocus(base).update(responded, false)).toBeUndefined()
})

it('shows a crisis shot once before a same-tick decision for split vs batch', () => {
  const focus = createConsequenceFocus(base)
  const decision = { ...event('evacuated', 17400, [crisis.eventId]), kind: 'evacuation' }
  const active = { ...base, tick: 17400, crises: [crisis],
    events: [event(crisis.eventId, 17400), decision] }
  expect(focus.update(active, false)).toMatchObject({ tribeId: 'aru' })
  const after = { ...active, tick: 17401 }
  expect(focus.update(after, false)).toBeUndefined()
  expect(createConsequenceFocus(base).update(after, false)).toBeUndefined()
  expect(focus.update({ ...active, tick: 17402, crises: [{ ...crisis, startedAt: 17402 }] }, false)).toBeUndefined()
})

it('keeps focus when a warning becomes an impact and ends it on a decision linked to the impact', () => {
  const focus = createConsequenceFocus(base)
  const warning = { ...base, tick: 17400, crises: [{ ...crisis, phase: 'warning' as const }],
    events: [event(crisis.eventId, 17400)] }
  const impact = { ...warning, tick: 17401, crises: [{ ...crisis, startedAt: 17401 }],
    events: [...warning.events, { ...event('impact', 17401, [crisis.eventId]), kind: crisis.kind }] }
  expect(focus.update(warning, false)).toBeDefined()
  expect(focus.update(impact, false)).toBeDefined()
  const evacuation = { ...event('evacuated', 17402, ['impact']), kind: 'evacuation' }
  expect(focus.update({ ...impact, tick: 17402, events: [...impact.events, evacuation] }, false))
    .toBeUndefined()
})
