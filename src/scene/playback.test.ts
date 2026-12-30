import { describe, expect, it } from 'vitest'
import { PerspectiveCamera, Vector3 } from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { observeManualOrbit } from './Camera'
import type { Placement } from './inhabitants'
import type { Terrain } from './terrain'
import type { Community, Snapshot, StoryEvent } from '../sim/protocol'
import type { Cell, WorldMap } from '../world/types'
import { aruPath, clearLandingTrees, createPlayback, rescueLanding, roundedTrailPoint, updatePlayback } from './playback'

const cells: Cell[] = [
  { id: 0, direction: [0, 0, 1], height: 0.02, moisture: 0, biome: 'beach', freshWater: false, food: 0, neighbors: [1], downstream: null },
  { id: 1, direction: [0.6, 0, 0.8], height: -0.01, moisture: 0, biome: 'shallow', freshWater: false, food: 0, neighbors: [0, 2], downstream: null },
  { id: 2, direction: [0.96, 0, 0.28], height: 0.01, moisture: 0, biome: 'beach', freshWater: false, food: 0, neighbors: [1], downstream: null },
]
const start = { tribeId: 'aru', cellId: 0 } as const
const world: WorldMap = {
  seed: 'test', generatorVersion: 1, seaLevel: 0, cells, starts: [start], faces: [], usedFallback: false,
}
const community: Community = {
  ...start, nextCellId: null, progress: 0, trail: [], route: [], boats: false,
  population: 25, food: 10, mood: '', goal: '', reason: '',
}
const dawn: Snapshot = { tick: 0, seaLevel: 0, communities: [community], events: [] }
const moving: Community = { ...community, nextCellId: 1, progress: 0.5 }

describe('scene playback', () => {
  it('uses the submerged saddle as ground only after sea retreat and floats boats on returning water', () => {
    const low = { ...dawn, tick: 7500, seaLevel: -0.02, communities: [{ ...community, cellId: 1 }] }
    const frame = createPlayback(world, low)
    expect(frame.seaLevel).toBe(-0.02)
    expect(frame.poses.get('aru')!.position.length()).toBeCloseTo(0.99)
    const flood = { ...low, tick: 10200, seaLevel: 0, communities: [{ ...low.communities[0], boats: true }] }
    updatePlayback(frame, flood, 0.04, false)
    expect(frame.seaLevel).toBeGreaterThan(-0.02)
    expect(frame.seaLevel).toBeLessThan(0)
    updatePlayback(frame, flood, 0.04, true)
    expect(frame.seaLevel).toBe(0)
    expect(frame.poses.get('aru')!.position.length()).toBeCloseTo(1)
  })

  it('uses authoritative progress along the sphere and smooths across cell changes', () => {
    const halfway = { ...dawn, tick: 10, communities: [moving] }
    const frame = createPlayback(world, dawn)
    updatePlayback(frame, halfway, 0.04, false)
    const point = frame.poses.get('aru')!.position
    expect(point.x).toBeGreaterThan(0)
    expect(point.x).toBeLessThan(0.318)
    updatePlayback(frame, halfway, 0.04, true)
    expect(point.x).toBeCloseTo(0.318, 2)
    expect(point.length()).toBeCloseTo(1.005, 4)
    const next = { ...halfway, tick: 11,
      communities: [{ ...moving, cellId: 1, nextCellId: 2, progress: 0.1 }] }
    updatePlayback(frame, next, 0.016, false)
    expect(point.x).toBeGreaterThan(0.318)
    expect(point.x).toBeLessThan(0.6)
    for (let i = 0; i < 180; i++) updatePlayback(frame, next, 1 / 60, false)
    expect(point.x).toBeGreaterThan(0.6)
  })

  it('joins trail and remaining route without repeating the current edge endpoints', () => {
    expect(aruPath({ ...moving, cellId: 1, nextCellId: 2, trail: [0, 1], route: [1, 2, 0] }))
      .toEqual([0, 1, 2, 0])
  })

  it('leaves the walking trail at the last known land cell during a rescue voyage', () => {
    expect(aruPath({ ...moving, cellId: 1, nextCellId: 2, boats: true, trail: [0, 1], route: [2, 0] }))
      .toEqual([0, 1])
  })
})

it('lights the launch shore before rescue and keeps it lit after the voyage', () => {
  const lights: StoryEvent = { id: 'lights', kind: 'lights', tick: 10200, cellId: 1,
    participants: ['neya', 'aru'], reason: '', causeIds: [], title: 'Огни на берегу' }
  const rescue: StoryEvent = { ...lights, id: 'rescue', kind: 'rescue', tick: 10300 }
  const finished: StoryEvent = { ...lights, id: 'end', kind: 'finished', tick: 10800, cellId: 2 }
  expect(rescueLanding([])).toBeUndefined()
  expect(rescueLanding([lights])?.cellId).toBe(1)
  expect(rescueLanding([lights, rescue, finished])?.cellId).toBe(1)
})

it('rounds a turn without breaking continuity at the shared waypoint', () => {
  const a = new Vector3(-0.2, 0, 1).normalize()
  const b = new Vector3(0, 0, 1)
  const c = new Vector3(0, 0.2, 1).normalize()
  const entering = roundedTrailPoint(new Vector3(), a, b, 1, undefined, c)
  const leaving = roundedTrailPoint(new Vector3(), b, c, 0, a)
  expect(entering.distanceTo(leaving)).toBeLessThan(1e-8)
  expect(entering.x).toBeLessThan(0)
  expect(entering.y).toBeGreaterThan(0)
  expect(entering.length()).toBeCloseTo(1)
})

it('uses the visible final or historical cell even while the snapshot is paused', () => {
  const flood: StoryEvent = { id: 'flood', kind: 'flood', tick: 10200, cellId: 0,
    participants: ['aru'], reason: '', causeIds: [], title: 'Вода вернулась' }
  const outcome: StoryEvent = { ...flood, id: 'finished', kind: 'finished', tick: 10800, cellId: 2 }
  const paused = { ...dawn, tick: 10800, events: [flood, outcome] }
  const frame = createPlayback(world, paused)
  updatePlayback(frame, paused, 1 / 60, false, '2')
  expect(frame.eventCell?.id).toBe(2)
  updatePlayback(frame, paused, 1 / 60, false, '0')
  expect(frame.eventCell?.id).toBe(0)
  updatePlayback(frame, paused, 1 / 60, false, undefined)
  expect(frame.eventCell).toBeUndefined()
})

it('separates groups stopping at a shared landing on the dry side of the waterline', () => {
  const coast = { ...cells[0], neighbors: [1, 2] }
  const map: WorldMap = {
    ...world, cells: [coast, ...cells.slice(1)],
    starts: [start, { tribeId: 'neya', cellId: 2 }],
  }
  const sample: Terrain['sample'] = direction => {
    const height = direction[0] < -0.002 ? -0.02 : 0.02
    return { position: direction, normal: direction, height }
  }
  const lights: StoryEvent = { id: 'lights', kind: 'lights', tick: 10290, cellId: 0,
    participants: ['neya', 'aru'], reason: '', causeIds: [], title: 'Огни на берегу' }
  const passengers = { ...dawn, tick: 10457, events: [lights], communities: [
    { ...community, boats: true }, { ...community, tribeId: 'neya' as const, boats: true },
  ] }
  const frame = createPlayback(map, passengers, sample)
  const aru = frame.poses.get('aru')!
  const neya = frame.poses.get('neya')!
  expect(aru.position.distanceTo(neya.position)).toBeCloseTo(0)

  const ashore = { ...passengers, tick: 10458, communities: passengers.communities.map(group => ({ ...group, boats: false })) }
  const ordinary = createPlayback(map, { ...ashore, events: [] }, sample)
  expect(ordinary.poses.get('aru')!.position.distanceTo(ordinary.poses.get('neya')!.position)).toBeGreaterThan(0.018)

  updatePlayback(frame, ashore, 1 / 60, false)
  expect(aru.position.distanceTo(neya.position)).toBeGreaterThan(0)
  for (let i = 0; i < 80; i++) updatePlayback(frame, ashore, 1 / 60, false)
  expect(aru.position.distanceTo(neya.position)).toBeGreaterThan(0.018)
  for (const pose of [aru, neya]) {
    expect(sample(pose.direction.toArray(), 0)!.height).toBeGreaterThan(frame.seaLevel)
    expect(pose.position.length()).toBeCloseTo(1.02)
  }
})

it('keeps following through taps and scripted updates, but yields to a real orbit and wheel input', () => {
  const ownerDocument = new EventTarget()
  const canvas = Object.assign(new EventTarget(), {
    ownerDocument, style: {}, clientHeight: 540,
    setPointerCapture() {}, releasePointerCapture() {},
  })
  const camera = new PerspectiveCamera(36)
  const orbitPosition = new Vector3(0, 0, 3.8)
  camera.position.copy(orbitPosition)
  const controls = new OrbitControls(camera, canvas as unknown as HTMLElement)
  let manualChanges = 0
  const stop = observeManualOrbit(controls, () => { manualChanges += 1 })

  function pointer(target: EventTarget, type: string, pointerType: 'mouse' | 'touch', x: number) {
    target.dispatchEvent(Object.assign(new Event(type), {
      pointerId: 1, pointerType, button: 0, clientX: x, clientY: 200, pageX: x, pageY: 200,
    }))
  }

  try {
    for (const pointerType of ['mouse', 'touch'] as const) {
      pointer(canvas, 'pointerdown', pointerType, 100)
      camera.position.set(0.15, 0.1, 3.6)
      stop.update()
      pointer(ownerDocument, 'pointermove', pointerType, 100)
      pointer(ownerDocument, 'pointerup', pointerType, 100)
      expect(manualChanges).toBe(0)
    }

    pointer(canvas, 'pointerdown', 'mouse', 100)
    pointer(ownerDocument, 'pointermove', 'mouse', 160)
    pointer(ownerDocument, 'pointerup', 'mouse', 160)
    expect(manualChanges).toBe(1)
    expect(camera.position.distanceTo(new Vector3(0.15, 0.1, 3.6))).toBeGreaterThan(0.1)

    camera.position.copy(orbitPosition)
    controls.target.set(0, 0, 0)
    stop.update()
    expect(camera.position.distanceTo(orbitPosition)).toBeLessThan(1e-8)
    expect(manualChanges).toBe(1)

    canvas.dispatchEvent(Object.assign(new Event('wheel', { cancelable: true }), { deltaY: -120, deltaMode: 0 }))
    expect(camera.position.length()).toBeLessThan(3.8)
    expect(manualChanges).toBe(2)
  } finally {
    stop.dispose()
    controls.dispose()
  }
})

it('opens the rescue landing for the travellers and preserves groves away from it', () => {
  const palm: Placement = { position: [0.02, 0, 1.012], up: [0, 0, 1], size: 0.023, yaw: 0, shade: 1 }
  const grove = { ...palm, position: [0.12, 0, 1.02] as const }
  const trees = [palm, grove]
  const frame = createPlayback(world, dawn)
  expect(clearLandingTrees(trees, frame.rescueCell)).toBe(trees)

  const lights: StoryEvent = { id: 'lights', kind: 'lights', tick: 10290, cellId: 0,
    participants: ['neya', 'aru'], reason: '', causeIds: [], title: 'Огни на берегу' }
  const sailing = { ...dawn, tick: lights.tick, events: [lights] }
  updatePlayback(frame, sailing, 1 / 60, false)
  expect(clearLandingTrees(trees, frame.rescueCell)).toEqual([grove])

  updatePlayback(frame, sailing, 1 / 60, false, '2')
  expect(frame.eventCell?.id).toBe(2)
  expect(clearLandingTrees(trees, frame.rescueCell)).toEqual([grove])
})
