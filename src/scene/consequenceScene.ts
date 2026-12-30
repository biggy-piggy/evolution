import { Matrix4, Object3D, Vector3 } from 'three'
import { capturedCity, capturedRoute } from '../sim/cityPower'
import type { Belief, Connection, Crisis, Snapshot } from '../sim/protocol'
import type { Cell, TribeId, WorldMap } from '../world/types'
import { CityGeometry, cityUp, localSurface, radialOffset, surfaceAt, tangent } from './cityGeometry'
import { rgb, type Terrain, type Vec3 } from './terrain'

const gold = 0xffaf39
const ivory = 0xffe6a2
const red = 0xff372e
const ash = 0x38313a
const basalt = 0x53464a
const foam = 0xa2e1d8
const dryClearance = 0.0007
const crisisLimit = 24
const footprintLimit = 8
export const lanternBob = 0.00055

type Link = Pick<Connection, 'path' | 'span' | 'mode'> & { patrolled: boolean; rescueLights: boolean }
export interface ConsequenceDescription {
  beliefs: readonly Belief[]
  crises: readonly Crisis[]
  links: readonly Link[]
  isolatedSites: readonly number[]
}

function cityKey(tribeId: TribeId, home: number) {
  return `${tribeId}:${home}`
}

export function describeConsequences(snapshot: Snapshot): ConsequenceDescription {
  const beliefs = new Map<string, Belief>()
  for (const community of snapshot.communities) {
    if (community.population <= 0 || community.society?.mergedInto) continue
    for (const belief of community.memory?.beliefs ?? []) {
      if (belief.foundedAt > snapshot.tick) continue
      const key = JSON.stringify([belief.cellId, belief.sourceEventId])
      if (!beliefs.has(key)) beliefs.set(key, belief)
    }
  }

  const automation = snapshot.automation?.uprising ? snapshot.automation : undefined
  const call = automation?.blackout.length ? snapshot.events.find(event => event.id === automation.eventId
    && event.kind === 'automation-response' && event.tick <= snapshot.tick) : undefined
  const rescue = call && snapshot.events.find(event => event.kind === 'rescue'
    && event.tick <= call.tick && call.causeIds.includes(event.id))
  const controlled = new Set<string>()
  const links: Link[] = []
  for (const link of snapshot.links ?? []) {
    if (!link.closed || (link.mode !== 'bridge' && link.mode !== 'road')) continue
    const patrolled = capturedRoute(automation, link)
    if (patrolled) {
      controlled.add(cityKey(link.from, link.path[0]))
      controlled.add(cityKey(link.to, link.path[link.path.length - 1]))
    }
    // The response event publishes the rescue signal before the bridge gains an active ferry.
    const rescueLights = link.ferryActive === true || Boolean(call && rescue && link.mode === 'bridge'
      && call.participants.includes(link.from) && call.participants.includes(link.to)
      && link.span.includes(call.cellId) && link.span.includes(rescue.cellId))
    links.push({ mode: link.mode, path: link.path, span: link.span, patrolled, rescueLights })
  }
  const isolatedSites: number[] = []
  for (const group of snapshot.communities) {
    if (group.population <= 0 || group.society?.mergedInto) continue
    const home = group.society?.home ?? group.cellId
    if (capturedCity(automation, group.tribeId, home) && !controlled.has(cityKey(group.tribeId, home))) {
      isolatedSites.push(home)
    }
  }
  const crises: Crisis[] = []
  const sites = new Set<string>()
  const recorded = (snapshot.crises ?? []).filter(crisis => crisis.startedAt <= snapshot.tick
    && !(crisis.kind === 'war' && crisis.phase === 'trace' && !crisis.impactId))
    .sort((a, b) => Number(a.phase === 'trace') - Number(b.phase === 'trace') || b.startedAt - a.startedAt)
  for (const crisis of recorded) {
    const key = `${crisis.kind}:${crisis.cellId}`
    if (sites.has(key)) continue
    sites.add(key)
    crises.push(crisis)
    if (crises.length === crisisLimit) break
  }
  return { beliefs: [...beliefs.values()].slice(0, 20), crises, links, isolatedSites }
}

export type ConsequenceShape = 'box' | 'rock' | 'column' | 'roof' | 'lamp' | 'glow' | 'beam' | 'smoke' | 'paper' | 'reflection'
export interface Motion {
  kind: 'pilgrims' | 'evacuation' | 'lantern' | 'drone' | 'smoke'
  origin: Vector3
  phase: number
  destination?: Vector3
}
export interface ConsequencePart {
  shape: ConsequenceShape
  matrix: Matrix4
  tint: number
  motion?: Motion
}

interface Site {
  cell: Cell
  normal: Vector3
  east: Vector3
  north: Vector3
}
interface SurfacePoint {
  normal: Vector3
  height: number
}

export function buildConsequenceScene(world: WorldMap, sample: Terrain['sample'], view: ConsequenceDescription,
  sea: number, deckSea = sea) {
  const parts: ConsequencePart[] = []
  const motions: Motion[] = []
  const surfaces = new CityGeometry()
  const object = new Object3D()
  const closed = new Set<string>()

  for (const belief of view.beliefs) {
    const site = siteAt(belief.cellId)
    if (site) shrine(site)
  }
  for (const crisis of view.crises) {
    const site = siteAt(crisis.cellId)
    if (site) damage(site, crisis)
  }
  for (const link of view.links) closure(link)
  const occupied = new Set(view.isolatedSites)
  for (const id of occupied) {
    const site = siteAt(id)
    if (!site || !onLand(site)) continue
    const base = center(site)
    drone(base, site.east, 0)
    drone(base.clone().addScaledVector(site.north, 0.034), site.east, 1)
  }

  return { parts, motions, surfaces }

  function siteAt(id: number): Site | undefined {
    const cell = world.cells[id]
    if (!cell) return
    const normal = new Vector3(...cell.direction)
    const east = tangent(normal, new Vector3())
    return { cell, normal, east, north: new Vector3().crossVectors(normal, east) }
  }

  function surface(site: Site, x = 0, z = 0): SurfacePoint {
    const normal = radialOffset(site.normal, site.east, site.north, x, z)
    const ground = localSurface(world, sample, normal, site.cell)
    return { normal, height: ground?.height ?? site.cell.height }
  }

  function position(point: SurfacePoint, lift = 0) {
    return point.normal.clone().multiplyScalar(1 + point.height + lift)
  }

  function center(site: Site) { return position(surface(site)) }
  function onLand(site: Site) { return surface(site).height > sea + dryClearance }

  function place(shape: ConsequenceShape, at: Vector3, size: Vec3, tint: number, yaw = 0, motion?: Motion) {
    object.position.copy(at)
    object.quaternion.setFromUnitVectors(cityUp, at.clone().normalize())
    object.rotateY(yaw)
    if (shape === 'glow' || shape === 'reflection') object.rotateX(-Math.PI / 2)
    object.scale.set(...size)
    store(shape, tint, motion)
  }

  function bar(a: Vector3, b: Vector3, width: number, height: number, tint: number, motion?: Motion,
    shape: 'box' | 'lamp' = 'box') {
    object.position.lerpVectors(a, b, 0.5)
    object.up.copy(object.position).normalize()
    object.lookAt(b)
    object.scale.set(width, height, a.distanceTo(b))
    store(shape, tint, motion)
  }

  function store(shape: ConsequenceShape, tint: number, motion?: Motion) {
    object.updateMatrix()
    parts.push({ shape, matrix: object.matrix.clone(), tint, motion })
  }

  function glow(at: Vector3, width: number, depth: number, tint: number, yaw = 0, motion?: Motion) {
    place('glow', at, [width, depth, 1], tint, yaw, motion)
  }

  function ribbon(site: Site, x: number, z: number, length: number, width: number, bend: number, tint: number, lift: number) {
    let last: [Vector3, Vector3] | undefined
    const color = rgb(tint)
    for (let i = 0; i <= 12; i++) {
      const t = i / 12
      const along = z + (t - 0.5) * length
      const drift = Math.sin(t * Math.PI * 2) * bend
      const half = width * (0.32 + Math.sin(t * Math.PI) * 0.68) * 0.5
      const row = [-half, half].map(side => {
        const point = surface(site, x + drift + side, along)
        return point.height >= sea - 0.001 ? position(point, Math.max(lift, sea - point.height + 0.0008)) : undefined
      })
      const [a, b] = row
      if (last && a && b) surfaces.ribbon(last[0], last[1], a, b, color)
      last = a && b ? [a, b] : undefined
    }
  }

  function shrine(site: Site) {
    const shore = site.cell.neighbors.map(id => world.cells[id])
      .filter((cell): cell is Cell => !!cell && cell.height < sea)
      .sort((a, b) => b.height - a.height)[0]
    // Put the monument on the shoulder of a real landing, clear of the main approach.
    const shoulder = shore && new Vector3(...shore.direction)
    if (shoulder) {
      shoulder.addScaledVector(site.normal, -shoulder.dot(site.normal)).normalize()
        .multiplyScalar(0.023).addScaledVector(site.east, 0.012)
    }
    // When the sacred cell is flooded, a dry bank within the cell can still host the rite.
    const altar = [
      ...(shoulder ? [[shoulder.dot(site.east), shoulder.dot(site.north)]] : []),
      [0, 0], [0.017, 0], [-0.017, 0], [0, 0.017], [0, -0.017],
    ]
      .map(([x, z]) => surface(site, x, z)).find(point => point.height > sea + dryClearance)
    if (!altar) return
    const precinct = { ...site, normal: altar.normal, east: tangent(altar.normal, new Vector3()) }
    precinct.north = new Vector3().crossVectors(altar.normal, precinct.east)
    const stone = 0x978278
    const base = position(altar)
    const lift = (height: number) => base.clone().addScaledVector(altar.normal, height)
    place('column', lift(0.001), [0.019, 0.004, 0.019], basalt)
    place('column', lift(0.0025), [0.015, 0.004, 0.015], stone)
    for (let i = 0; i < 6; i++) {
      const angle = i * Math.PI / 3
      const plate = lift(0.0084).addScaledVector(precinct.east, Math.cos(angle) * 0.0058)
        .addScaledVector(precinct.north, Math.sin(angle) * 0.0058)
      place('column', plate, [0.0026, 0.0105, 0.0026], stone)
      place('lamp', plate.clone().addScaledVector(altar.normal, 0.0041), [0.0028, 0.0010, 0.0028], gold)
    }
    place('roof', lift(0.015), [0.018, 0.006, 0.018], 0x426064, Math.PI / 4)
    place('column', lift(0.020), [0.0024, 0.006, 0.0024], stone)
    place('lamp', lift(0.023), [0.0038, 0.0039, 0.0038], ivory)
    glow(lift(0.024), 0.034, 0.034, gold)
    place('lamp', lift(0.007), [0.005, 0.0057, 0.005], ivory)

    for (let i = 0; i < 10; i++) {
      const angle = i * Math.PI / 5
      const offset = (distance: number, along: number) =>
        surface(precinct, Math.cos(angle) * distance - Math.sin(angle) * along,
          Math.sin(angle) * distance + Math.cos(angle) * along)
      const point = offset(0.013 + (i % 3) * 0.0025, 0)
      const next = offset(0.014 + (i % 3) * 0.0025, 0.0055)
      if (Math.min(point.height, next.height) <= sea + dryClearance) continue
      person(position(point), position(next), i, 'pilgrims')
    }

    // Follow this bank into nearby actual sea, checking each candidate against rendered terrain.
    if (shore) lanternPath(altar.normal, new Vector3(...shore.direction), site.cell, shore, 22)
  }

  function person(origin: Vector3, destination: Vector3, index: number, kind: 'pilgrims' | 'evacuation') {
    const motion: Motion = { kind, origin, destination, phase: (index * 0.618) % 1 }
    motions.push(motion)
    const up = origin.clone().normalize()
    const at = (height: number) => origin.clone().addScaledVector(up, height)
    place('column', at(0.002), [0.0024, 0.0044, 0.0024],
      kind === 'pilgrims' ? [0x6a364a, 0x9d6943, 0x536a5c][index % 3] : 0x527282, 0, motion)
    place('rock', at(0.0048), [0.0014, 0.00155, 0.0014], 0xe7bc95, 0, motion)
    place('lamp', at(0.0027).addScaledVector(tangent(up, new Vector3()), 0.0018),
      [0.0017, 0.0017, 0.0017], kind === 'pilgrims' ? gold : ivory, 0, motion)
  }

  function lanternPath(from: Vector3, to: Vector3, a: Cell, b: Cell, count: number) {
    const side = new Vector3().crossVectors(from, to).normalize()
    if (side.lengthSq() < 0.5) return
    for (let i = 0; i < count; i++) {
      const t = (i + 1) / (count + 1)
      const n = from.clone().lerp(to, t).addScaledVector(side, Math.sin(i * 2.4) * 0.011 * Math.sin(t * Math.PI)).normalize()
      const bed = surfaceAt(sample, n, a, b)?.height ?? a.height * (1 - t) + b.height * t
      if (bed > sea - 0.0016) continue
      const origin = n.clone().multiplyScalar(1 + sea)
      const motion: Motion = { kind: 'lantern', origin, phase: t }
      motions.push(motion)
      const at = (height: number) => origin.clone().addScaledVector(n, height)
      const yaw = t * 9
      place('column', at(0.0026), [0.0084, 0.0018, 0.0084], 0xbb6531, yaw, motion)
      place('paper', at(0.0064), [0.0071, 0.0059, 0.0071], 0xffa947, yaw, motion)
      place('roof', at(0.0097), [0.0062, 0.0019, 0.0062], 0xca7639, Math.PI / 4 + yaw, motion)
      place('reflection', at(0.00135), [0.017, 0.027 + (i % 3) * 0.005, 1], 0xf48630, t * 2, motion)
    }
  }

  function damage(site: Site, crisis: Crisis) {
    const { phase, kind } = crisis
    const impact = phase === 'impact'
    const warning = phase === 'warning'
    if (crisis.refuge !== undefined && phase !== 'trace'
      && (warning ? crisis.evacuated !== 0 : (crisis.evacuated ?? 0) > 0)) evacuate(site, crisis.refuge)
    if (warning) {
      const location = surface(site)
      if (location.height < sea) location.height = sea
      signal(position(location, 0.0005), 0xffc159)
      return
    }

    const affected = [...new Set([crisis.cellId, ...crisis.cells])].slice(0, footprintLimit)
    const water = kind === 'tsunami' || kind === 'flood' || kind === 'damBreak'
    for (const [index, id] of affected.entries()) {
      const local = siteAt(id)
      if (!local) continue
      const active = impact && index < 3
      if (water) {
        inundation(local, kind, active, index === 0)
        continue
      }
      if (!onLand(local)) continue
      const size = index === 0 ? 1 : 0.68
      if (kind === 'earthquake' || kind === 'eruption') {
        ribbon(local, 0, 0, 0.088 * size, 0.008, 0.008, 0x2d272c, 0.0012)
        ribbon(local, 0.005, 0, 0.079 * size, 0.005, 0.008, active && kind === 'eruption' ? 0xf44919 : 0x65443e, 0.0021)
        debris(local, 12, size, basalt)
        if (kind === 'eruption' && index === 0) {
          const n = local.normal
          const base = center(local)
          place('rock', base.clone().addScaledVector(n, 0.005), [0.055, 0.022, 0.052], 0x51404a)
          place('column', base.clone().addScaledVector(n, 0.017), [0.017, 0.005, 0.017], active ? 0x981f16 : ash)
          if (active) plume(local, 0.019, 1.5, 0x7d625a, 0xff591e)
        }
      } else if (kind === 'fire') {
        ribbon(local, 0, 0, 0.085 * size, 0.048 * size, 0.006, 0x442d28, 0.0018)
        for (let i = 0; i < 12; i++) {
          const point = surface(local, Math.sin(i * 2.4) * (0.006 + i * 0.002), (i - 5) * 0.005)
          if (point.height <= sea) continue
          place('roof', position(point, 0.006), [0.0048, 0.016 + (i % 3) * 0.003, 0.0048], ash, i)
          if (active && i % 2 === 0) {
            place('lamp', position(point, 0.002), [0.0045, 0.005 + i * 0.0004, 0.0045], i % 4 === 0 ? gold : red)
            glow(position(point, 0.003), 0.028, 0.028, 0xff5d1b)
          }
        }
        if (active) plume(local, 0.012, 1.2, 0x635650, 0xfb6a2a)
      } else if (kind === 'war') {
        ribbon(local, 0, 0, 0.075 * size, 0.009, 0.009, 0x523b30, 0.0014)
        for (let i = 0; i < 6; i++) {
          const point = surface(local, Math.sin(i * 1.5) * 0.008, (i - 2.5) * 0.011)
          if (point.height <= sea) continue
          place('box', position(point, 0.0028), [0.006, 0.006, 0.011], i % 2 ? basalt : 0x786052, i * 0.65)
          if (active && i % 2 === 0) signal(position(point), 0xff6638)
        }
        debris(local, 6, size, ash)
      } else {
        ribbon(local, 0, 0, 0.078 * size, 0.052 * size, 0.003, 0x57534a, 0.0014)
        debris(local, 8, size, 0x6b6660)
        if (index === 0) {
          place('column', position(surface(local, 0.004, 0), 0.008), [0.020, 0.016, 0.020], 0x605960)
          place('rock', position(surface(local, 0.009, 0.008), 0.010), [0.016, 0.018, 0.013], 0x393841)
          if (active) plume(local, 0.016, 1.9, 0x757273, 0xfd7644)
        }
        for (let i = 0; i < 10; i++) {
          const angle = i / 10 * Math.PI * 2
          const point = surface(local, Math.cos(angle) * 0.029 * size, Math.sin(angle) * 0.029 * size)
          if (point.height > sea) signal(position(point), 0xffb635)
        }
      }
    }
  }

  function debris(site: Site, count: number, scale: number, tint: number) {
    for (let i = 0; i < count; i++) {
      const distance = (0.008 + i * 0.0028) * scale
      const point = surface(site, Math.sin(i * 2.4) * distance, Math.cos(i * 2.4) * distance)
      if (point.height <= sea) continue
      const size = (0.004 + (i % 3) * 0.003) * scale
      place('rock', position(point, size * 0.18), [size * 1.4, size * 0.79, size], i % 3 === 0 ? ash : tint, i)
    }
  }

  function plume(site: Site, lift: number, size: number, tint: number, hot: number) {
    for (let i = 0; i < 9; i++) {
      const point = surface(site, i * i * 0.00024, Math.sin(i * 1.8) * 0.0028)
      const spread = (0.012 + i * 0.0023) * size
      const origin = position(point, lift + i * 0.0062 * size)
      const motion: Motion = { kind: 'smoke', origin, phase: (i * 0.618) % 1 }
      motions.push(motion)
      place('smoke', origin, [spread, spread * 1.1, spread], i < 3 ? 0x4b3b3c : tint, i, motion)
    }
    glow(position(surface(site), lift + 0.001), 0.056, 0.046, hot)
  }

  function inundation(site: Site, kind: Crisis['kind'], active: boolean, source: boolean) {
    const surge = kind === 'tsunami'
    const width = surge ? 0.065 : 0.047
    ribbon(site, 0, 0, 0.095, width, 0.009, active ? 0x426e78 : 0x756c57, active ? 0.0020 : 0.0012)
    ribbon(site, -0.004, 0, 0.083, width * 0.47, 0.009, active ? 0x649e9e : 0x516b62, active ? 0.0025 : 0.0017)
    for (let i = 0; i < 7; i++) {
      const z = (i - 3) * 0.013
      const point = surface(site, Math.sin(i * 2.4) * 0.016, z)
      if (point.height < sea - 0.004) continue
      if (active && (surge || i % 2 === 1)) {
        const crest = Math.max(sea - point.height, 0) + 0.0027 + (surge ? 0.004 : 0)
        place('rock', position(point, crest), [0.020, surge ? 0.009 : 0.003, 0.0034], foam, i * 0.24)
      } else if (point.height > sea) {
        place('box', position(point, 0.0018), [0.0039, 0.0035, 0.014], 0x63534a, i * 2.4)
      }
    }
    if (source && kind === 'damBreak') {
      for (const side of [-1, 1]) {
        const point = surface(site, side * 0.019, -0.009)
        if (point.height < sea - 0.004) continue
        place('box', position(point, 0.005), [0.019, 0.013, 0.007], 0x82766c, side * 0.24)
      }
    }
  }

  function evacuate(site: Site, id: number) {
    const refuge = siteAt(id)
    if (!refuge || site.cell.id === id || !onLand(refuge)) return
    // Use real adjacent terrain, rather than a straight line that can cross water.
    const queue = [site.cell]
    const parents = new Map<number, Cell | undefined>([[site.cell.id, undefined]])
    function passable(a: Cell, b: Cell) {
      if (b.height <= sea + dryClearance) return false
      for (const t of [0.2, 0.4, 0.6, 0.8]) {
        const n = new Vector3(...a.direction).lerp(new Vector3(...b.direction), t).normalize()
        const height = surfaceAt(sample, n, a, b)?.height ?? a.height * (1 - t) + b.height * t
        if (height <= sea + dryClearance) return false
      }
      return true
    }
    for (let i = 0; i < queue.length && i < 96 && !parents.has(id); i++) {
      const cell = queue[i]
      for (const next of cell.neighbors) {
        const neighbor = world.cells[next]
        if (!neighbor || parents.has(next) || !passable(cell, neighbor)) continue
        parents.set(next, cell)
        queue.push(neighbor)
      }
    }
    if (!parents.has(id)) {
      // A coastal evacuation may be by water. Transport remains in the traffic layer.
      signal(center(refuge), ivory)
      return
    }
    const route = [refuge.cell]
    for (let parent = parents.get(id); parent; parent = parents.get(parent.id)) route.unshift(parent)
    const people = 12
    for (let i = 0; i < people; i++) {
      const t = (i + 0.5) / people * (route.length - 1)
      const edge = Math.floor(t)
      const a = route[edge], b = route[edge + 1]
      const point = (fraction: number) => {
        const n = new Vector3(...a.direction).lerp(new Vector3(...b.direction), fraction).normalize()
        const height = surfaceAt(sample, n, a, b)?.height ?? a.height * (1 - fraction) + b.height * fraction
        return { normal: n, height }
      }
      const from = point(t - edge), to = point(Math.min(1, t - edge + 0.07))
      if (Math.min(from.height, to.height) > sea) person(position(from), position(to), i, 'evacuation')
    }
    signal(center(refuge), ivory)
  }

  function signal(base: Vector3, tint: number) {
    const n = base.clone().normalize()
    place('column', base.clone().addScaledVector(n, 0.005), [0.0027, 0.010, 0.0027], 0x534551)
    const top = base.clone().addScaledVector(n, 0.011)
    place('lamp', top, [0.0044, 0.0039, 0.0044], tint)
    glow(top, 0.026, 0.026, tint)
  }

  function closure(link: Link) {
    const ids = link.mode === 'bridge' ? link.span : link.path
    const a = world.cells[ids[0]], b = world.cells[ids[ids.length - 1]]
    if (!a || !b || a === b) return
    const key = [a.id, b.id].sort((x, y) => x - y).join('/')
    if (closed.has(key)) return
    closed.add(key)
    const origin = new Vector3(...a.direction), end = new Vector3(...b.direction)
    const across = new Vector3().crossVectors(origin, end).normalize()
    if (across.lengthSq() < 0.5) return

    if (link.mode === 'road') {
      const from = world.cells[ids[1]]
      if (!from) return
      const n = origin.clone().lerp(new Vector3(...from.direction), 0.25).normalize()
      const height = surfaceAt(sample, n, a, from)?.height ?? a.height
      if (height <= sea + dryClearance) return
      const at = n.multiplyScalar(1 + height + 0.002)
      gate(at, across, 0.013)
      if (link.patrolled) drone(at, across, 0)
      return
    }

    // The bridge deck starts at the same bank samples used by the city scene.
    const startHeight = surfaceAt(sample, origin, a)?.height ?? a.height
    const endHeight = surfaceAt(sample, end, b)?.height ?? b.height
    if (Math.min(startHeight, endHeight) < deckSea - 0.003) return
    const start = origin.clone().multiplyScalar(1 + Math.max(startHeight + 0.002, deckSea + 0.004))
    const finish = end.clone().multiplyScalar(1 + Math.max(endHeight + 0.002, deckSea + 0.004))
    const width = Math.min(0.024, Math.max(0.017, origin.distanceTo(end) * 0.097))
    gate(start, across, width)
    gate(finish, across, width)
    if (link.patrolled) {
      for (let i = 0; i < 3; i++) {
        const t = 0.22 + i * 0.28
        const n = origin.clone().lerp(end, t).normalize()
        const base = n.multiplyScalar(1 + Math.max(sea + 0.018, startHeight * (1 - t) + endHeight * t + 0.014))
        drone(base, across, i)
      }
    }
    if (link.rescueLights) {
      for (let i = 1; i < ids.length; i++) {
        const from = world.cells[ids[i - 1]], to = world.cells[ids[i]]
        if (!from || !to) continue
        const start = new Vector3(...from.direction).addScaledVector(across, 0.035).normalize()
        const end = new Vector3(...to.direction).addScaledVector(across, 0.035).normalize()
        lanternPath(start, end, from, to, 10)
      }
    }
  }

  function gate(base: Vector3, across: Vector3, width: number) {
    const n = base.clone().normalize()
    const edge = (side: number, height: number) => base.clone().addScaledVector(n, height).addScaledVector(across, side * width)
    const frame = 0x492b32
    bar(edge(-0.49, 0.009), edge(0.49, 0.009), 0.0034, 0.0026, frame)
    bar(edge(-0.49, 0.002), edge(0.49, 0.002), 0.0034, 0.0026, frame)
    for (let i = 0; i <= 8; i++) {
      const t = i / 8 - 0.5
      place('box', edge(t, 0.0056), [0.0014, 0.0105, 0.0014], frame)
      place('lamp', edge(t, 0.0066), [0.0016, 0.006, 0.0016], red)
    }
    signal(edge(-0.56, 0.002), red)
    signal(edge(0.56, 0.002), red)
    glow(edge(0, 0.011), width * 1.9, 0.032, 0xf1241d)
  }

  function drone(base: Vector3, across: Vector3, index: number) {
    const n = base.clone().normalize()
    const altitude = index === 1 ? 0.083 : 0.062
    const origin = base.clone().addScaledVector(n, altitude)
    const motion: Motion = { kind: 'drone', origin, phase: index * 0.33 }
    motions.push(motion)
    const forward = new Vector3().crossVectors(n, across).normalize()
    const at = (x: number, y: number, z: number) =>
      origin.clone().addScaledVector(across, x).addScaledVector(n, y).addScaledVector(forward, z)
    bar(at(0, 0, -0.012), at(0, 0, 0.012), 0.017, 0.008, 0x59677b, motion)
    bar(at(0, 0.004, -0.008), at(0, 0.004, 0.008), 0.012, 0.003, 0x9caab5, motion)
    for (const fore of [-1, 1]) {
      bar(at(-0.005, 0.001, fore * 0.0127), at(0.005, 0.001, fore * 0.0127),
        0.0038, 0.0052, 0xff493a, motion, 'lamp')
    }
    for (const sign of [-1, 1]) {
      for (const fore of [-1, 1]) {
        const hub = at(sign * 0.018, 0.003, fore * 0.010)
        bar(at(0, 0, fore * 0.006), hub, 0.0038, 0.0027, 0x526279, motion)
        place('column', hub, [0.008, 0.0047, 0.008], 0x65727c, 0, motion)
        bar(hub, at(sign * 0.025, 0.006, fore * 0.010), 0.002, 0.0015, 0x8e9ba8, motion)
        bar(hub, at(sign * 0.011, 0.006, fore * 0.010), 0.002, 0.0015, 0x8e9ba8, motion)
        place('lamp', at(sign * 0.019, 0.0054, fore * 0.010), [0.0051, 0.0035, 0.0051], 0xff392d, 0, motion)
        glow(at(sign * 0.019, 0.0064, fore * 0.010), 0.016, 0.016, 0xff3626, 0, motion)
      }
    }
    place('lamp', at(0, -0.006, 0), [0.0083, 0.0052, 0.0083], 0xff623e, 0, motion)
    place('beam', at(0, -altitude * 0.48 - 0.006, 0), [0.049, altitude * 0.96, 0.049], 0xff4238, 0, motion)
    glow(base, 0.058, 0.052, 0xf04433)
  }
}
