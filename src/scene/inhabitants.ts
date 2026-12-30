import type { Cell, TribeId, WorldMap } from '../world/types'
import { add, cross, dot, lerp, mix, randomFor, scale, smooth, subtract, unit } from './terrain'
import type { SurfaceSample, Terrain, Vec3 } from './terrain'
import { buildRivers } from './rivers'

export type Flora = 'forest' | 'acacia' | 'pine' | 'palm' | 'outcrop' | 'scrub'

export interface Placement {
  readonly position: Vec3
  readonly up: Vec3
  readonly size: number
  readonly yaw: number
  readonly shade: number
}

export interface Walker {
  readonly route: readonly Vec3[]
  readonly phase: number
  readonly speed: number
  readonly size: number
}

export interface Camp {
  readonly tribe: TribeId
  readonly fire: Placement
  readonly shelters: readonly Placement[]
  readonly people: readonly Walker[]
}

export interface Inhabitants {
  readonly plants: Record<Flora, readonly Placement[]>
  readonly camps: readonly Camp[]
  readonly herd: readonly Walker[]
  readonly rivers: ReturnType<typeof buildRivers>
  readonly rain: readonly Placement[]
}

const localY: Vec3 = [0, 1, 0]
const localX: Vec3 = [1, 0, 0]

export function surfaceFrame(normal: Vec3) {
  const east = unit(cross(Math.abs(normal[1]) > 0.97 ? localX : localY, normal))
  return { east, north: cross(normal, east) }
}

function offset(direction: Vec3, x: number, y: number) {
  const { east, north } = surfaceFrame(direction)
  return unit(add(add(direction, scale(east, x)), scale(north, y)))
}

function place(sample: SurfaceSample, size: number, random: () => number, tilt = 0.25): Placement {
  const radial = unit(sample.position)
  return {
    position: sample.position,
    up: unit(mix(radial, sample.normal, tilt)),
    size, yaw: random() * Math.PI * 2, shade: lerp(0.74, 1.22, random()),
  }
}

interface Clearance {
  readonly position: Vec3
  readonly radius: number
}

function routeFor(center: Vec3, terrain: Terrain, search: readonly number[], seaLevel: number,
  radius: number, random: () => number, clearance: readonly Clearance[] = []) {
  const phase = random() * Math.PI * 2
  const route: Vec3[] = []
  for (let i = 0; i < 24; i++) {
    const theta = i / 24 * Math.PI * 2 + phase
    const direction = offset(center, Math.cos(theta) * radius, Math.sin(theta) * radius * 0.65)
    let sample: SurfaceSample | undefined
    for (const id of search) {
      sample = terrain.sample(direction, id)
      if (sample) break
    }
    if (!sample || sample.height < seaLevel + 0.0009 || dot(sample.normal, direction) < 0.73
      || clearance.some(point => Math.hypot(...subtract(point.position, sample.position)) < point.radius)) return []
    route.push(sample.position)
  }
  return route
}

function placeHerd(cell: Cell, terrain: Terrain, cells: Map<number, Cell>, seaLevel: number,
  camps: readonly Camp[], random: () => number): Walker[] {
  const nearby = new Set([cell.id, ...cell.neighbors])
  for (const id of [...nearby]) for (const neighbor of cells.get(id)?.neighbors ?? []) nearby.add(neighbor)
  const clearance = camps.flatMap(camp => [
    { position: camp.fire.position, radius: camp.tribe === 'aru' ? 0.053 : 0.036 },
    ...camp.shelters.map(shelter => ({ position: shelter.position, radius: 0.033 })),
  ])
  const { east, north } = surfaceFrame(cell.direction)
  const pastures = [...nearby].flatMap(id => {
    const candidate = cells.get(id)
    if (!candidate || candidate.height < seaLevel + 0.012 || candidate.height > 0.071) return []
    const proximity = dot(cell.direction, candidate.direction)
    const preference = candidate.biome === 'grass' ? 0.02 : candidate.biome === 'forest' ? 0.008 : 0
    const heading = unit(subtract(candidate.direction, cell.direction))
    const beyondCamp = dot(heading, north) * 0.025 - Math.abs(dot(heading, east)) * 0.008
    return [{ candidate, score: proximity + preference + candidate.food * 0.006 + beyondCamp }]
  }).sort((a, b) => b.score - a.score)
  let best: Walker[] = []
  for (const { candidate } of pastures) {
    const group: Walker[] = []
    const search = [candidate.id, ...candidate.neighbors, ...nearby]
    for (let i = 0; i < 24 && group.length < 7; i++) {
      const bearing = i * 2.39996
      const spread = lerp(0.008, 0.036, random())
      const center = offset(candidate.direction, Math.cos(bearing) * spread, Math.sin(bearing) * spread)
      const route = routeFor(center, terrain, search, seaLevel, lerp(0.0038, 0.008, random()), random,
        [...clearance, ...group.map(animal => ({ position: animal.route[0], radius: 0.018 }))])
      if (route.length) group.push({ route, phase: random(), speed: lerp(0.021, 0.046, random()), size: lerp(0.013, 0.022, random()) * 0.8 })
    }
    if (group.length > best.length) best = group
    if (best.length >= 5) break
  }
  return best
}

function mapCamps(world: WorldMap, terrain: Terrain, cells: Map<number, Cell>, random: () => number) {
  const camps: Camp[] = []
  for (const start of world.starts) {
    const cell = cells.get(start.cellId)
    if (!cell) continue
    const ground = terrain.sample(cell.direction, cell.id)
    if (!ground || ground.height < world.seaLevel) continue
    const fire = place(ground, 0.0145, random)
    const shelters: Placement[] = []
    const people: Walker[] = []
    const phase = random() * Math.PI * 2
    for (let i = 0; i < 8 && shelters.length < 4; i++) {
      const bearing = [0, 2, 4, 6, 1, 3, 5, 7][i] / 8 * Math.PI * 2 + phase
      const radius = lerp(0.024, 0.035, random())
      const direction = offset(cell.direction, Math.cos(bearing) * radius, Math.sin(bearing) * radius)
      const sample = terrain.sample(direction, cell.id)
      if (!sample || sample.height < world.seaLevel + 0.001 || dot(sample.normal, direction) < 0.7) continue
      shelters.push(place(sample, lerp(0.015, 0.027, random()), random, 0.55))
    }
    const search = [cell.id, ...cell.neighbors]
    const openPaths = [{ position: fire.position, radius: 0.009 },
      ...shelters.map(shelter => ({ position: shelter.position, radius: shelter.size * 0.49 + 0.003 }))]
    for (let i = 0; i < 30 && people.length < 7; i++) {
      const bearing = i * 2.39996 + phase
      const distance = lerp(0.013, 0.037, random())
      const center = offset(cell.direction, Math.cos(bearing) * distance, Math.sin(bearing) * distance)
      const route = routeFor(center, terrain, search, world.seaLevel, lerp(0.0025, 0.0058, random()), random, openPaths)
      if (!route.length) continue
      people.push({ route, phase: random(), speed: lerp(0.028, 0.062, random()), size: lerp(0.0075, 0.0105, random()) })
      openPaths.push({ position: route[0], radius: 0.009 })
    }
    camps.push({ tribe: start.tribeId, fire, shelters, people })
  }
  const aru = world.starts.find(start => start.tribeId === 'aru')
  const home = aru && cells.get(aru.cellId)
  const herd = home ? placeHerd(home, terrain, cells, world.seaLevel, camps, random) : []
  return { camps, herd }
}

export function prepareInhabitants(world: WorldMap, terrain: Terrain): Inhabitants {
  const cells = new Map(world.cells.map(cell => [cell.id, cell]))
  const { camps, herd } = mapCamps(world, terrain, cells, randomFor(world.seed + '/camps'))
  const random = randomFor(world.seed + '/groves')
  const plants: Record<Flora, Placement[]> = { forest: [], acacia: [], pine: [], palm: [], outcrop: [], scrub: [] }
  const rain: Placement[] = []
  const campDirections = camps.map(camp => unit(camp.fire.position))
  const rainy = world.cells.filter(cell => cell.height > 0.023 && cell.moisture > 0.63
    && cell.direction[0] > 0.38 && cell.direction[2] > 0.36 && cell.direction[1] > 0.04
    && campDirections.every(direction => dot(cell.direction, direction) < 0.986))
  const rainCell = rainy[Math.floor(random() * rainy.length)]
  if (rainCell) {
    const storm = terrain.sample(rainCell.direction, rainCell.id)
    if (storm) rain.push(place(storm, 0.065, random))
  }

  for (const face of world.faces) {
    const [a, b, c] = face.map(id => cells.get(id))
    if (!a || !b || !c || Math.max(a.height, b.height, c.height) < world.seaLevel + 0.004) continue
    const area = Math.hypot(...cross(subtract(b.direction, a.direction), subtract(c.direction, a.direction))) * 0.5
    const attempts = Math.min(90, area * 2350)
    const count = Math.floor(attempts + random())
    for (let i = 0; i < count; i++) {
      const root = Math.sqrt(random())
      const t = random()
      const wa = 1 - root, wb = root * (1 - t), wc = root * t
      const nearest = wa > wb && wa > wc ? a : wb > wc ? b : c
      const direction = unit(add(add(scale(a.direction, wa), scale(b.direction, wb)), scale(c.direction, wc)))
      if (campDirections.some(radial => dot(direction, radial) > 0.99946)) continue
      const h = a.height * wa + b.height * wb + c.height * wc - world.seaLevel
      const moisture = a.moisture * wa + b.moisture * wb + c.moisture * wc
      if (h < 0.004) continue
      const cover = Math.sin(direction[0] * 89 + Math.cos(direction[1] * 59) * 2.8)
        * Math.cos(direction[2] * 74 + direction[1] * 31)
      const density = smooth(-0.74, 0.65, cover)
      const kind: Flora = h > 0.085 || nearest.biome === 'rock' || nearest.biome === 'snow' ? 'outcrop'
        : nearest.biome === 'desert' ? 'scrub'
        : h < 0.018 && moisture > 0.55 && Math.abs(direction[1]) < 0.61 ? 'palm'
        : h > 0.053 && direction[1] > 0.25 ? 'pine'
        : nearest.biome === 'forest' || moisture > 0.62 ? 'forest'
        : 'acacia'
      const chance = { forest: 1.07, palm: 0.67, pine: 0.84, acacia: 0.195, outcrop: 0.15, scrub: 0.40 }[kind]
      if (random() > chance * lerp(0.14, 1.12, density)) continue
      const point = terrain.sample(direction, nearest.id)
      if (!point || point.height < world.seaLevel + 0.004 || (kind !== 'outcrop' && dot(point.normal, direction) < 0.67)) continue
      const size = { forest: 0.0188, palm: 0.018, pine: 0.016, acacia: 0.022, outcrop: 0.007, scrub: 0.008 }[kind]
      plants[kind].push(place(point, size * lerp(0.56, 1.55, random()), random, kind === 'outcrop' ? 0.76 : 0.18))
    }
  }
  return { camps, herd, plants, rivers: buildRivers(world, terrain), rain }
}
