import { MathUtils, Vector3 } from 'three'
import type { Community, Snapshot, StoryEvent } from '../sim/protocol'
import type { Cell, TribeId, WorldMap } from '../world/types'
import type { Placement } from './inhabitants'
import type { Terrain } from './terrain'

interface Pose {
  readonly position: Vector3
  readonly direction: Vector3
  readonly forward: Vector3
  initialized: boolean
  sharedStop: boolean
}

export interface ScenePlayback {
  readonly world: WorldMap
  readonly sample?: Terrain['sample']
  readonly poses: ReadonlyMap<TribeId, Pose>
  readonly source: Vector3
  readonly destination: Vector3
  readonly landingSpots: Map<TribeId, Vector3>
  snapshot: Snapshot
  eventCell?: Cell
  rescueCell?: Cell
  seaLevel: number
  version: number
  settled: boolean
  reducedMotion: boolean
}

export function createPlayback(world: WorldMap, snapshot: Snapshot, sample?: Terrain['sample']): ScenePlayback {
  const poses = new Map(world.starts.map(({ tribeId, cellId }): [TribeId, Pose] => {
    const cell = world.cells[cellId]
    const direction = cell ? new Vector3(...cell.direction) : new Vector3(0, 0, 1)
    return [tribeId, {
      direction, position: direction.clone().multiplyScalar(1 + (cell?.height ?? 0)),
      forward: new Vector3(), initialized: false, sharedStop: false,
    }]
  }))
  const frame: ScenePlayback = {
    world, sample, poses, snapshot, seaLevel: snapshot.seaLevel, version: 0, settled: false,
    source: new Vector3(), destination: new Vector3(), landingSpots: new Map(), reducedMotion: false,
  }
  frame.rescueCell = landingCell(world, snapshot)
  updateLandingSpots(frame)
  updatePlayback(frame, snapshot, 0, true)
  frame.reducedMotion = false
  return frame
}

export function updatePlayback(frame: ScenePlayback, snapshot: Snapshot, delta: number, reducedMotion: boolean,
  visibleEventCell?: string) {
  frame.eventCell = visibleEventCell ? frame.world.cells[Number(visibleEventCell)] : undefined
  const sameSnapshot = frame.snapshot === snapshot
  const sameMotion = frame.reducedMotion === reducedMotion
  if (sameSnapshot && sameMotion && frame.settled) return

  const { world, source, destination } = frame
  const elapsed = Math.min(delta, 0.08)
  const movement = reducedMotion ? 1 : 1 - Math.exp(-19 * elapsed)
  const tide = reducedMotion ? 1 : 1 - Math.exp(-9 * elapsed)
  const previousSeaLevel = frame.seaLevel
  if (frame.snapshot.events !== snapshot.events) frame.rescueCell = landingCell(world, snapshot)
  frame.snapshot = snapshot
  frame.reducedMotion = reducedMotion
  frame.seaLevel = MathUtils.lerp(frame.seaLevel, snapshot.seaLevel, tide)
  if (Math.abs(frame.seaLevel - snapshot.seaLevel) < 0.00001) frame.seaLevel = snapshot.seaLevel
  frame.settled = frame.seaLevel === snapshot.seaLevel
  let changed = frame.seaLevel !== previousSeaLevel
  if (!sameSnapshot || changed) updateLandingSpots(frame)

  for (const community of snapshot.communities) {
    const pose = frame.poses.get(community.tribeId)
    const cell = world.cells[community.cellId]
    if (!pose || !cell) continue
    const next = community.nextCellId === null ? undefined : world.cells[community.nextCellId]
    const progress = MathUtils.clamp(community.progress, 0, 1)
    const landing = frame.landingSpots.get(community.tribeId)
    pose.sharedStop = landing !== undefined
    if (landing) source.copy(landing)
    else source.set(...cell.direction)
    if (next) {
      destination.set(...next.direction)
      pose.forward.subVectors(destination, source).normalize()
      source.lerp(destination, progress).normalize()
    }
    const step = pose.initialized ? movement : 1
    pose.initialized = true
    if (pose.direction.distanceToSquared(source) < 1e-10) pose.direction.copy(source)
    else pose.direction.lerp(source, step).normalize()

    const n = pose.direction
    const ground = landing ? landingSurface(frame, n, cell) : frame.sample?.([n.x, n.y, n.z], cell.id)
    const surface = ground?.height ?? MathUtils.lerp(cell.height, next?.height ?? cell.height, progress)
    const radius = 1 + (community.boats ? Math.max(surface, frame.seaLevel) : surface)
    const previousRadius = pose.position.length()
    const height = Math.abs(previousRadius - radius) < 0.00001 ? radius : MathUtils.lerp(previousRadius, radius, step)
    frame.settled &&= n.distanceToSquared(source) < 1e-12 && height === radius
    source.copy(n).multiplyScalar(height)
    if (pose.position.distanceToSquared(source) > 1e-14) {
      pose.position.copy(source)
      changed = true
    }
  }
  if (changed) frame.version += 1
}

export function landingSurface(frame: ScenePlayback, direction: Vector3, cell: Cell) {
  const sample = frame.sample
  if (!sample) return undefined

  const point = [direction.x, direction.y, direction.z] as const
  const local = sample(point, cell.id)
  if (local) return local
  for (const neighbor of cell.neighbors) {
    const surface = sample(point, neighbor)
    if (surface) return surface
  }
  return undefined
}

function updateLandingSpots(frame: ScenePlayback) {
  frame.landingSpots.clear()
  if (!frame.sample) return
  const byCell = new Map<number, TribeId[]>()
  for (const group of frame.snapshot.communities) {
    if (group.boats || group.nextCellId !== null) continue
    const occupants = byCell.get(group.cellId)
    if (occupants) occupants.push(group.tribeId)
    else byCell.set(group.cellId, [group.tribeId])
  }

  for (const [id, tribeIds] of byCell) {
    const cell = frame.world.cells[id]
    if (tribeIds.length < 2 || !cell || cell.height <= frame.seaLevel) continue
    const center = new Vector3(...cell.direction)
    const land = cell.neighbors.map(neighbor => frame.world.cells[neighbor])
      .reduce<Cell>((highest, neighbor) => neighbor.height > highest.height ? neighbor : highest, cell)
    const inward = new Vector3(...land.direction)
    inward.addScaledVector(center, -center.dot(inward))
    if (inward.lengthSq() < 1e-8) inward.crossVectors(center, Math.abs(center.y) > 0.9 ? axisX : axisY)
    inward.normalize()
    const sideways = new Vector3().crossVectors(center, inward)
    const spots = [center]
    const candidate = new Vector3()

    for (const [index, tribeId] of tribeIds.sort().entries()) {
      if (index === 0) {
        frame.landingSpots.set(tribeId, center)
        continue
      }
      const spot = selectDrySpot() ?? center
      spots.push(spot)
      frame.landingSpots.set(tribeId, spot)
    }

    function selectDrySpot() {
      for (const radius of [0.026, 0.019, 0.012, 0.006, 0.003]) {
        for (const turn of [0, 0.25, -0.25, 0.5, -0.5, 0.75, -0.75, 1]) {
          const angle = turn * Math.PI
          candidate.copy(center).addScaledVector(inward, radius * Math.cos(angle))
            .addScaledVector(sideways, radius * Math.sin(angle)).normalize()
          if (spots.some(spot => spot.distanceToSquared(candidate) < (radius * 0.9) ** 2)) continue
          const ground = landingSurface(frame, candidate, cell)
          if (ground && ground.height > frame.seaLevel + 0.0005) return candidate.clone()
        }
      }
      return undefined
    }
  }
}

const axisX = new Vector3(1, 0, 0)
const axisY = new Vector3(0, 1, 0)

export function aruPath(community: Community): number[] {
  const cells: number[] = []
  const remaining = community.route[0] === community.cellId ? community.route.slice(1) : community.route
  const planned = community.boats ? [] : [community.nextCellId, ...remaining]
  for (const id of [...community.trail, community.cellId, ...planned]) {
    if (id !== null && id !== cells.at(-1)) cells.push(id)
  }
  return cells
}

export function rescueLanding(events: readonly StoryEvent[]) {
  // The beacon belongs to the launch site throughout the voyage and after the return.
  return events.find(event => event.kind === 'lights') ?? events.find(event => event.kind === 'rescue')
}

function landingCell(world: WorldMap, snapshot: Snapshot) {
  const rescue = rescueLanding(snapshot.events)
  return rescue && world.cells[rescue.cellId]
}

export function clearLandingTrees(items: readonly Placement[], landing?: Cell) {
  if (!landing) return items

  const [x, y, z] = landing.direction
  const clearing = items.filter(({ position: [px, py, pz], size }) => {
    const radius = 0.058 + size * 0.31
    return (x * px + y * py + z * pz) / Math.hypot(px, py, pz) < 1 - radius * radius / 2
  })
  return clearing.length === items.length ? items : clearing
}

export function roundedTrailPoint(out: Vector3, from: Vector3, to: Vector3, t: number,
  previous?: Vector3, following?: Vector3) {
  const corner = 0.16
  if (t < corner && previous && !previous.equals(to)) {
    const blend = (t + corner) / (2 * corner)
    return out.copy(from)
      .addScaledVector(previous, corner * (1 - blend) ** 2)
      .addScaledVector(to, corner * blend ** 2)
      .addScaledVector(from, -corner * ((1 - blend) ** 2 + blend ** 2))
      .normalize()
  }
  if (t > 1 - corner && following && !following.equals(from)) {
    const blend = (t - 1 + corner) / (2 * corner)
    return out.copy(to)
      .addScaledVector(from, corner * (1 - blend) ** 2)
      .addScaledVector(following, corner * blend ** 2)
      .addScaledVector(to, -corner * ((1 - blend) ** 2 + blend ** 2))
      .normalize()
  }
  return out.lerpVectors(from, to, t).normalize()
}
