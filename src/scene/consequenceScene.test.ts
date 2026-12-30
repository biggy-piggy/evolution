import { describe, expect, it } from 'vitest'
import { Vector3 } from 'three'
import { advance, newGame, snapshotOf } from '../sim/engine'
import type { Belief, Community, Connection, Crisis, Snapshot } from '../sim/protocol'
import { archiveSnapshot } from '../ui/historyView'
import type { Cell, WorldMap } from '../world/types'
import { buildConsequenceScene, describeConsequences, lanternBob } from './consequenceScene'
import { createPlayback, updatePlayback } from './playback'
import { buildTerrain } from './terrain'

const cells: Cell[] = [0.022, -0.024, -0.042, 0.024, 0.027].map((height, id) => ({
  id, height, direction: [Math.sin((id === 4 ? -1 : id) * 0.09), 0, Math.cos((id === 4 ? -1 : id) * 0.09)],
  neighbors: [[1, 4], [0, 2], [1, 3], [2, 4], [3, 0]][id],
  moisture: 0.6, biome: height > 0 ? 'grass' : 'ocean', food: 20, freshWater: true, downstream: null,
}))
const world: WorldMap = {
  seed: 'consequences', seaLevel: 0, cells, faces: [], starts: [], generatorVersion: 1, usedFallback: false,
}
const sample = (position: readonly [number, number, number]) => {
  const [x] = position
  const index = Math.asin(x) / 0.09
  const left = Math.max(0, Math.min(cells.length - 1, Math.floor(index)))
  const right = Math.min(cells.length - 1, left + 1)
  const mix = Math.max(0, index - left)
  return { position, height: cells[left].height * (1 - mix) + cells[right].height * mix, normal: [0, 0, 1] as const }
}
const belief: Belief = {
  name: 'Keepers', cellId: 0, sourceEventId: 'rescue', foundedAt: 9000,
  hospitality: true, reason: 'Survivors found the lights', practice: 'Launch lanterns',
}
const aru: Community = {
  tribeId: 'aru', cellId: 0, nextCellId: null, route: [], trail: [], progress: 0, boats: true,
  population: 50, food: 20, mood: '', goal: '', reason: '',
  memory: { relations: [], beliefs: [belief] },
}
const bridge: Connection = {
  from: 'aru', to: 'neya', path: [0, 1, 2, 3], span: [0, 1, 2, 3], mode: 'bridge', trips: 4, closed: true,
}
const flood: Crisis = {
  kind: 'flood', phase: 'impact', eventId: 'flood-1', tribeId: 'aru', cellId: 0, cells: [0, 1],
  startedAt: 17401, until: 17800, refuge: 4, evacuated: 20,
}
const base: Snapshot = { tick: 17999, seaLevel: 0, communities: [aru], events: [] }
type Response = NonNullable<NonNullable<Snapshot['automation']>['response']>
const uprising = (response?: Response): Snapshot => ({
  ...base, links: [bridge], automation: { checked: true, uprising: true, cities: [], blackout: ['aru'], response },
})

describe('consequence scenes', () => {
  it('uses the displayed tick, including when rewinding from a future state', () => {
    const current = { ...uprising('ferry'), crises: [flood] }
    const frame = createPlayback(world, current, sample)
    expect(describeConsequences(frame.snapshot).crises).toEqual([flood])
    const historic = { ...base, tick: 8999 }
    updatePlayback(frame, historic, 0, true)
    expect(describeConsequences(frame.snapshot)).toEqual(describeConsequences({ ...historic, communities: [] }))
    expect(describeConsequences({ ...current, tick: 17000 }).crises).toEqual([])
  })

  it('shares one shrine per founding story and locates floating lanterns over real water', () => {
    const duplicate = { ...aru, tribeId: 'neya' as const }
    const snapshot = { ...base, communities: [aru, duplicate] }
    const description = describeConsequences(snapshot)
    expect(description.beliefs).toEqual([belief])
    const scene = buildConsequenceScene(world, sample, description, 0)
    expect(scene.motions.filter(motion => motion.kind === 'pilgrims').length).toBeGreaterThan(0)
    const afloat = scene.motions.filter(motion => motion.kind === 'lantern')
    expect(afloat.length).toBeGreaterThan(5)
    expect(afloat.every(({ origin }) => sample(origin.clone().normalize().toArray()).height < 0)).toBe(true)
    for (const motion of afloat) {
      const lantern = scene.parts.filter(part => part.motion === motion)
      expect(lantern.map(part => part.shape)).toEqual(['column', 'paper', 'roof', 'reflection'])
      for (const part of lantern) {
        const reflection = part.shape === 'reflection'
        const lowest = new Vector3(0, reflection ? 0 : -0.5, 0).applyMatrix4(part.matrix)
        const clearance = lowest.length() - motion.origin.length() - (reflection ? 0 : lanternBob)
        expect(clearance).toBeGreaterThan(0.001)
      }
    }
  })

  it('keeps evacuation on a dry path to the real refuge and stops it once a trace remains', () => {
    const impact = buildConsequenceScene(world, sample, describeConsequences({ ...base, crises: [flood] }), 0)
    expect(impact.motions.filter(motion => motion.kind === 'evacuation').length).toBeGreaterThan(0)
    const trace = buildConsequenceScene(world, sample, describeConsequences({
      ...base, crises: [{ ...flood, phase: 'trace' }],
    }), 0)
    expect(trace.motions.filter(motion => motion.kind === 'evacuation')).toEqual([])
    expect(trace.surfaces.positions.length).toBeGreaterThan(0)
  })

  it.each(['earthquake', 'eruption', 'tsunami', 'flood', 'fire', 'war', 'damBreak', 'plantAccident'] as const)(
    'renders geometry and a persistent surface trace for %s', kind => {
      const scene = (phase: Crisis['phase']) => buildConsequenceScene(world, sample, describeConsequences({
        ...base, crises: [{ ...flood, kind, phase, impactId: `${kind}-impact` }],
      }), 0)
      expect(scene('impact').parts.length).toBeGreaterThan(0)
      expect(scene('trace').parts.length).toBeGreaterThan(0)
      expect(scene('trace').surfaces.positions.length).toBeGreaterThan(0)
    },
  )

  it('renders a war trace only after combat and preserves it after a later peaceful settlement', () => {
    const peace: Crisis = {
      ...flood, kind: 'war', phase: 'trace', eventId: 'peace', startedAt: 17801, until: 17808,
    }
    const fought: Crisis = {
      ...peace, eventId: 'war', impactId: 'combat', startedAt: 17401, until: 17501,
    }
    const viewOf = (crises: readonly Crisis[]) => describeConsequences({ ...base, communities: [], crises })
    const withoutCombat = buildConsequenceScene(world, sample, viewOf([peace]), 0)
    expect(withoutCombat.parts).toHaveLength(0)
    expect(withoutCombat.surfaces.positions).toHaveLength(0)

    const view = viewOf([fought, peace])
    expect(view.crises).toEqual([fought])
    const aftermath = buildConsequenceScene(world, sample, view, 0)
    expect(aftermath.parts.length).toBeGreaterThan(0)
    expect(aftermath.surfaces.positions.length).toBeGreaterThan(0)
  })

  it('uses closed connections and the current response for drones, gates and rescue lights', () => {
    const scene = (snapshot: Snapshot) => buildConsequenceScene(world, sample, describeConsequences(snapshot), 0)
    const blocked = scene(uprising())
    expect(blocked.motions.filter(motion => motion.kind === 'drone').length).toBeGreaterThan(0)
    const drone = blocked.motions.find(motion => motion.kind === 'drone')!
    const equipment = blocked.parts.filter(part => part.motion === drone)
    expect(equipment.filter(part => part.shape === 'lamp' && part.tint >> 16 === 0xff)).toHaveLength(7)
    expect(equipment.filter(part => part.shape === 'beam')).toHaveLength(1)
    const rescued = scene({ ...uprising('ferry'), communities: [], links: [{ ...bridge, ferryActive: true }] })
    expect(rescued.motions.some(motion => motion.kind === 'lantern')).toBe(true)
    const isolated = scene({ ...uprising('isolated'), communities: [] })
    expect(isolated.motions.some(motion => motion.kind === 'lantern')).toBe(false)
    const restored = scene({ ...uprising('restored'), communities: [], links: [{ ...bridge, closed: false }] })
    expect(restored.motions.some(motion => motion.kind === 'drone')).toBe(false)
    expect(scene({ ...base, communities: [], links: [{ ...bridge, closed: false }] }).parts).toEqual([])
  })

  it('assigns drones by city address when another city of the same tribe keeps independent services', () => {
    const society: NonNullable<Community['society']> = {
      home: 0, ancestry: ['aru'], skills: ['power'], buildings: ['city'],
      generation: 1, endurance: 1, adaptation: 0, trips: 0,
      local: { biome: 'grass', freshWater: true, food: 20, temperature: 16, rain: 0, snow: 0 },
    }
    const independentRoad: Connection = { ...bridge, mode: 'road', span: [], path: [4, 0, 3] }
    const automation: NonNullable<Snapshot['automation']> = {
      checked: true, uprising: true, blackout: ['aru'],
      cities: [
        { tribeId: 'aru', home: 0, level: 'city', forecasts: 2 },
        { tribeId: 'aru', home: 4, level: 'advice', forecasts: 0 },
      ],
    }
    const snapshot: Snapshot = {
      ...base, automation, links: [independentRoad],
      communities: [
        { ...aru, cellId: 4, society },
        { ...aru, cellId: 0, society: { ...society, home: 4 } },
      ],
    }

    const view = describeConsequences(snapshot)
    expect(view.links.map(link => link.patrolled)).toEqual([false])
    expect(view.isolatedSites).toEqual([0])
    expect(describeConsequences({ ...snapshot, links: [independentRoad, bridge] }))
      .toMatchObject({ links: [{ patrolled: false }, { patrolled: true }], isolatedSites: [] })

    const legacy = { ...automation, cities: [{ tribeId: 'aru' as const, level: 'city' as const, forecasts: 2 }] }
    expect(describeConsequences({ ...snapshot, automation: legacy, links: [] }).isolatedSites).toEqual([0, 4])
  })

  it('shows the call for rescue before the ferry starts, using the response event in the current frame', () => {
    const snapshot = uprising()
    const ready: Snapshot = {
      ...snapshot, communities: [], tick: 17700, automation: { ...snapshot.automation!, eventId: 'response' },
      events: [{
        id: 'rescue', kind: 'rescue', tick: 9000, cellId: 0, participants: ['aru', 'neya'], causeIds: [],
        title: '', reason: '',
      }, {
        id: 'response', kind: 'automation-response', tick: 17700, cellId: 2, participants: ['aru', 'neya'],
        causeIds: ['check', 'rescue'], title: '', reason: '',
      }],
    }
    const scene = (snapshot: Snapshot) => buildConsequenceScene(world, sample, describeConsequences(snapshot), 0)
    expect(scene(ready).motions.some(motion => motion.kind === 'lantern')).toBe(true)
    expect(scene({ ...ready, tick: 17400 }).motions.some(motion => motion.kind === 'lantern')).toBe(false)
  })

  it.each([{ seed: '9', ferry: true }, { seed: '20', ferry: false }])(
    'renders the current and archived uprising in world $seed', { timeout: 20000 }, ({ seed, ferry }) => {
      const state = advance(newGame(seed), 18000)
      const final = snapshotOf(state)
      const terrain = buildTerrain(state.map)
      const at = (tick: number) => archiveSnapshot(final.history!.find(frame => frame.tick === tick)!, final.events)
      const frame = createPlayback(state.map, final, terrain.sample)
      const render = (snapshot: Snapshot) => {
        updatePlayback(frame, snapshot, 0, true)
        const view = describeConsequences(frame.snapshot)
        return { view, ...buildConsequenceScene(state.map, terrain.sample, view, frame.seaLevel) }
      }

      expect(final.automation?.uprising).toBe(true)
      expect(final.automation?.response === 'ferry').toBe(ferry)
      const ending = render(final)
      expect(ending.motions.some(motion => motion.kind === 'drone')).toBe(final.automation?.response !== 'restored')
      expect(ending.view.links.some(link => link.rescueLights)).toBe(ferry)
      const call = at(17700)
      expect(call.links?.some(link => link.ferryActive)).toBe(false)
      const duringCall = render(call)
      expect(duringCall.view.links.some(link => link.rescueLights)).toBe(ferry)
      const blockade = render(at(17400))
      expect(blockade.motions.some(motion => motion.kind === 'drone')).toBe(true)
      expect(blockade.view.links.some(link => link.rescueLights)).toBe(false)
      expect(render(at(15000)).motions.some(motion => motion.kind === 'drone')).toBe(false)
      if (ferry) {
        const ordinaryRite = buildConsequenceScene(state.map, terrain.sample, { ...duringCall.view, links: [] }, call.seaLevel)
        const count = (scene: typeof ordinaryRite) => scene.motions.filter(motion => motion.kind === 'lantern').length
        expect(count(duringCall)).toBeGreaterThan(count(ordinaryRite))
      }
    },
  )
})
