import { Vector3 } from 'three'
import type { Connection, Snapshot } from '../sim/protocol'
import type { WorldMap } from '../world/types'
import { CityGeometry, localSurface, radialOffset, surfaceAt, tangent } from './cityGeometry'
import { hasRoadApproach, pierLayout, portPassage, seaBand } from './citySites'
import { routeBlackout } from './planetWeather'
import { rgb, type Terrain } from './terrain'

type Transport = 'wagon' | 'car' | 'sail' | 'ship' | 'ferry'
export interface TrafficLane {
  readonly kind: Transport
  readonly points: readonly Vector3[]
  readonly distances: readonly number[]
  readonly length: number
  readonly phase: number
  readonly vehicles: number
}

type Link = Pick<Connection, 'path' | 'span' | 'mode'> & {
  modern: boolean
  approach: boolean
  closed: boolean
  ferryActive: boolean
  dark: boolean
  docks?: readonly [ReturnType<typeof portPassage> | undefined, ReturnType<typeof portPassage> | undefined]
}

export function cityLinks(snapshot: Snapshot): Link[] {
  const modern = new Set(snapshot.communities.filter(group =>
    group.population > 0 && !group.society?.mergedInto && group.society?.skills.includes('transport')).map(group => group.tribeId))
  return (snapshot.links ?? []).filter(link => link.mode !== 'trail').map(link => {
    const ordered = link.from < link.to
    const span = ordered ? link.span : [...link.span].reverse()
    const ferryActive = link.mode === 'bridge' && link.closed === true && link.ferryActive === true
    return {
      path: ordered ? link.path : [...link.path].reverse(),
      span,
      mode: link.mode, modern: modern.has(link.from) || modern.has(link.to),
      approach: hasRoadApproach(link, snapshot.communities),
      closed: link.closed === true,
      ferryActive,
      dark: routeBlackout(snapshot, link),
      docks: ferryActive ? [dockAt(span[0]), dockAt(span.at(-1))] : undefined,
    }
  })

  function dockAt(id?: number) {
    if (id !== undefined && snapshot.communities.some(({ population, society }) =>
      population > 0 && society?.port === id && !society.mergedInto && society.buildings.includes('port'))) {
      return portPassage(snapshot.links, id)
    }
    return undefined
  }
}

export function linkLayoutKey(snapshot: Snapshot, links: readonly Link[]) {
  // Trips and tick are simulation counters. They don't change the visible geometry.
  return JSON.stringify([seaBand(snapshot.seaLevel), links.some(link => link.ferryActive) ? snapshot.seaLevel : null, links])
}

function segments(ids: readonly number[]) {
  const edges = new Set<string>()
  for (let i = 1; i < ids.length; i++) edges.add(edgeKey(ids[i - 1], ids[i]))
  return edges
}

function edgeKey(a: number, b: number) {
  return a < b ? `${a}/${b}` : `${b}/${a}`
}

export function buildCityConnections(world: WorldMap, sample: Terrain['sample'], links: readonly Link[], sea: number, ferryWater = sea) {
  const geo = new CityGeometry()
  const traffic: TrafficLane[] = []
  const roads = new Set<string>()
  const seen = new Set<string>()
  const junctions = new Set<number>()
  const bridgeEdges = new Set(links.filter(link => link.mode === 'bridge').flatMap(link => [...segments(link.span)]))
  const darkEdges = new Set(links.filter(link => link.dark && link.approach).flatMap(link => [...segments(link.path)]))
  const darkJunctions = new Set(links.filter(link => link.dark && link.approach).flatMap(link => link.path))
  for (const link of links) {
    if (link.dark || !link.approach) continue
    for (const edge of segments(link.path)) darkEdges.delete(edge)
    for (const junction of link.path) darkJunctions.delete(junction)
  }
  const roadColor = rgb(0x756451)
  const vergeColor = rgb(0xad9270)
  const asphalt = rgb(0x48515b)
  const asphaltVerge = rgb(0x777e81)
  const roadWidths = new Set(links.filter(link => link.approach && link.modern).flatMap(link => [...segments(link.path)]))

  for (const link of links) {
    const id = JSON.stringify(link)
    if (seen.has(id)) continue
    seen.add(id)
    const spanEdges = segments(link.span)
    let drive: Vector3[] = []
    if (link.mode === 'bridge') {
      geo.electrified = !link.dark
      const bridge = buildBridge(link.span)
      if (!link.closed) addLane(link.modern ? 'car' : 'wagon', bridge)
      if (link.ferryActive) addFerry(link, true)
    }
    if (link.mode === 'ferry' && !link.closed) addFerry(link, false)
    if (!link.approach) continue
    for (let i = 1; i < link.path.length; i++) {
      const a = link.path[i - 1], b = link.path[i]
      const key = edgeKey(a, b)
      if (spanEdges.has(key) || bridgeEdges.has(key)) {
        addLane(link.modern ? 'car' : 'wagon', drive)
        drive = []
        continue
      }
      const modern = roadWidths.has(key)
      const width = modern ? 0.008 : 0.0065
      const draw = !roads.has(key)
      roads.add(key)
      if (draw) {
        roadJunction(a, modern, width)
        roadJunction(b, modern, width)
      }
      geo.electrified = !darkEdges.has(key)
      const slices = edgeSamples(a, b, 0.012)
      let last: [Vector3, Vector3, Vector3, Vector3] | undefined
      let lastLights: readonly Vector3[] | undefined
      for (const [index, { n, side, height }] of slices.entries()) {
        if (height < sea + 0.0007) {
          addLane(link.modern ? 'car' : 'wagon', drive)
          drive = []
          last = undefined
          lastLights = undefined
          continue
        }
        const center = n.clone().multiplyScalar(1 + height + 0.002)
        if (!link.closed) append(drive, center)
        if (!draw) continue
        const drape = (offset: number, lift: number) => {
          const direction = n.clone().addScaledVector(side, offset).normalize()
          const ground = surfaceAt(sample, direction, world.cells[a], world.cells[b])
          return direction.multiplyScalar(1 + (ground?.height ?? height) + lift)
        }
        const current: [Vector3, Vector3, Vector3, Vector3] = [
          drape(-width * 0.5, 0.0014), drape(width * 0.5, 0.0014),
          drape(-width * 0.38, 0.0019), drape(width * 0.38, 0.0019),
        ]
        if (last) {
          // Edge strips and roadway meet along shared boundaries.
          geo.ribbon(last[0], last[2], current[0], current[2], modern ? asphaltVerge : vergeColor)
          geo.ribbon(last[2], last[3], current[2], current[3], modern ? asphalt : roadColor)
          geo.ribbon(last[3], last[1], current[3], current[1], modern ? asphaltVerge : vergeColor)
        }
        if (modern) {
          const limits = [-1, 1].map(sign => drape(sign * width * 0.46, 0.0027))
          if (lastLights) {
            for (const [k, edge] of limits.entries()) geo.strip(lastLights[k], edge, 0.0029, 0xffa029)
          }
          if (index % 2 === 1) {
            const lampBase = drape(width * 0.53, 0.001)
            geo.place('box', lampBase.clone().addScaledVector(n, 0.0022), n, [0.0007, 0.0044, 0.0007], 0x655b55)
            geo.place('lamp', lampBase.clone().addScaledVector(n, 0.0048), n, [0.00175, 0.0014, 0.00175], 0xff9d36)
            geo.glow(limits[1], 0.014)
          }
          lastLights = limits
        }
        last = current
      }
    }
    addLane(link.modern ? 'car' : 'wagon', drive)
  }

  return { geo, traffic }

  function roadJunction(id: number, modern: boolean, width: number) {
    if (junctions.has(id)) return
    const cell = world.cells[id]
    if (!cell) return
    const n = new Vector3(...cell.direction)
    const center = surfaceAt(sample, n, cell)
    if (!center || center.height < sea + 0.001) return
    junctions.add(id)
    const east = tangent(n, new Vector3()), north = new Vector3().crossVectors(east, n)
    const hub = n.clone().multiplyScalar(1 + center.height + 0.0017)
    const rim = Array.from({ length: 10 }, (_, i) => {
      const t = i * Math.PI / 5
      const outward = radialOffset(n, east, north, Math.cos(t) * width * 0.45, Math.sin(t) * width * 0.45)
      const ground = surfaceAt(sample, outward, cell)
      return outward.multiplyScalar(1 + (ground?.height ?? center.height) + 0.0017)
    })
    for (const [i, point] of rim.entries()) geo.triangle(hub, point, rim[(i + 1) % rim.length], modern ? asphalt : roadColor)
    if (modern && !darkJunctions.has(id)) {
      geo.electrified = true
      geo.glow(hub.clone().addScaledVector(n, 0.002), 0.012, 0xffa731)
    }
  }

  function edgeSamples(a: number, b: number, step: number) {
    const from = world.cells[a], to = world.cells[b]
    if (!from || !to || a === b) return []
    const origin = new Vector3(...from.direction), end = new Vector3(...to.direction)
    const side = new Vector3().crossVectors(origin, end).normalize()
    const count = Math.max(2, Math.ceil(origin.angleTo(end) / step))
    return Array.from({ length: count + 1 }, (_, i) => {
      const t = i / count
      const n = origin.clone().lerp(end, t).normalize()
      const ground = t < 0.5 ? surfaceAt(sample, n, from, to) : surfaceAt(sample, n, to, from)
      return { n, side, height: ground?.height ?? from.height + (to.height - from.height) * t }
    })
  }

  function addFerry(link: Link, besideBridge: boolean) {
    const level = besideBridge ? ferryWater : sea + 0.001
    const tracks = waterTracks()
    if (besideBridge) {
      const start = world.cells[link.span[0]], end = world.cells[link.span.at(-1)!]
      if (!start || !end || tracks.length !== 1) return
      let track = approachPier(tracks[0], start, link.docks?.[0])
      track = approachPier(track.reverse(), end, link.docks?.[1]).reverse()
      addLane('ferry', clearBridge(track, link.span))
      return
    }
    for (const track of tracks) addLane(link.modern ? 'ship' : 'sail', track)

    function waterTracks() {
      const paths: Vector3[][] = []
      let wet: Vector3[] = []
      for (let i = 1; i < link.span.length; i++) {
        for (const { n, height } of edgeSamples(link.span[i - 1], link.span[i], 0.012)) {
          if (height < level) append(wet, n)
          else if (wet.length) {
            paths.push(wet)
            wet = []
          }
        }
      }
      if (wet.length) paths.push(wet)
      return paths
    }
  }

  function clearBridge(track: Vector3[], span: readonly number[]) {
    if (track.length < 2) return track
    const side = new Vector3(...world.cells[span[0]].direction)
      .cross(new Vector3(...world.cells[span.at(-1)!].direction)).normalize()
    // The initial bridge view looks north from the south side of the channel.
    if (side.y > 0) side.negate()
    const distances = trackDistances(track)
    const length = distances.at(-1)!
    const around = new Set(span)
    for (const id of span) for (const neighbor of world.cells[id].neighbors) around.add(neighbor)
    const cells = [...around].map(id => world.cells[id])
    const point = new Vector3()
    for (const shift of [0.048, 0.036, 0.026, 0.018, -0.036, -0.026, -0.018]) {
      // Keep both berths fixed. The channel can widen beside the deck and narrow at the banks.
      const detour = track.map((direction, i) => direction.clone()
        .addScaledVector(side, shift * Math.sin(Math.PI * distances[i] / length) ** 2).normalize())
      if (detour.slice(1).every((end, i) => waterBetween(detour[i], end))) return detour
    }
    return track

    function waterBetween(start: Vector3, end: Vector3) {
      const steps = Math.max(1, Math.ceil(start.distanceTo(end) / 0.003))
      for (let step = 0; step <= steps; step++) {
        point.lerpVectors(start, end, step / steps).normalize()
        if ((surfaceAt(sample, point, ...cells)?.height ?? Infinity) >= ferryWater) return false
      }
      return true
    }
  }

  function approachPier(track: Vector3[], port: WorldMap['cells'][number], passage?: ReturnType<typeof portPassage>) {
    const pier = passage && pierLayout(world, sample, port, world.seaLevel, passage)
    if (!pier) return track
    const { pierSide, wet } = pier
    const entries = track.slice(0, Math.ceil(track.length / 2))
    for (const shift of [0, -0.014, 0.014]) {
      const berth = pier.berth.clone().addScaledVector(pierSide, shift).normalize()
      const candidates = entries.map((point, index) => ({ point, index, length: berth.distanceTo(point) }))
        .sort((a, b) => a.length - b.length)
      for (const { point, index, length } of candidates) {
        if (length > 0.075) break
        const steps = Math.max(1, Math.ceil(length / 0.004))
        const approach = Array.from({ length: steps }, (_, i) => berth.clone().lerp(point, i / steps).normalize())
        if (approach.every(direction => {
          const ground = localSurface(world, sample, direction, port) ?? localSurface(world, sample, direction, wet)
          return ground !== undefined && ground.height < ferryWater
        })) {
          for (let i = index; i < track.length; i++) append(approach, track[i])
          return approach
        }
      }
    }
    return track
  }

  function buildBridge(ids: readonly number[]) {
    const points: ReturnType<typeof edgeSamples> = []
    for (let i = 1; i < ids.length; i++) {
      const edge = edgeSamples(ids[i - 1], ids[i], 0.011)
      if (!edge.length) return []
      points.push(...(i === 1 ? edge : edge.slice(1)))
    }
    if (points.length < 3) return []
    const start = points[0], end = points[points.length - 1]
    if (start.height < sea - 0.003 || end.height < sea - 0.003) return []
    const spanLength = points.slice(1).reduce((sum, point, i) => sum + point.n.distanceTo(points[i].n), 0)
    const width = Math.min(0.018, Math.max(0.011, spanLength * 0.083))
    const rise = Math.min(0.092, Math.max(0.041, spanLength * 0.29))
    const towerA = Math.max(1, Math.round((points.length - 1) * 0.24))
    const towerB = points.length - 1 - towerA
    const towerLift = (index: number) => {
      if (index < towerA) return rise * index / towerA
      if (index > towerB) return rise * (points.length - 1 - index) / towerA
      const sag = 1 - ((index - towerA) / Math.max(1, towerB - towerA) * 2 - 1) ** 2
      return rise * (1 - 0.83 * sag)
    }
    const deck: Vector3[] = []
    const sideCable: Vector3[][] = [[], []]
    for (const [i, point] of points.entries()) {
      const t = i / (points.length - 1)
      const bankHeight = start.height * (1 - t) + end.height * t
      const arch = Math.sin(t * Math.PI)
      const height = 1 + Math.max(point.height + 0.002, bankHeight + 0.002, sea + 0.004) + arch * 0.010
      const center = point.n.clone().multiplyScalar(height)
      deck.push(center)
      if (i > 0) geo.beam(deck[i - 1], center, width, 0.0035, 0x7c7370)
      for (const [sideIndex, sign] of [-1, 1].entries()) {
        const offset = sign * width * 0.46
        const foot = center.clone().addScaledVector(point.side, offset)
        const top = foot.clone().addScaledVector(point.n, 0.004 + towerLift(i))
        const cables = sideCable[sideIndex]
        if (i > 0) {
          geo.beam(cables[i - 1], top, 0.00215, 0.00215, 0xffb344, 'cable')
          const guard = deck[i - 1].clone().addScaledVector(points[i - 1].side, offset)
          geo.beam(guard, foot, 0.0020, 0.0022, 0xff9b2b, 'cable')
          geo.strip(guard.clone().addScaledVector(points[i - 1].n, 0.002),
            foot.clone().addScaledVector(point.n, 0.002), 0.0065, 0xffa52f)
        }
        cables.push(top)
        geo.beam(foot, top, 0.00096, 0.00096, 0xd89545)
        geo.place('lamp', foot.clone().addScaledVector(point.n, 0.0022), point.n, [0.0022, 0.0022, 0.0022], 0xffa332)
        if (i === towerA || i === towerB) {
          const bed = point.n.clone().multiplyScalar(1 + point.height - 0.002).addScaledVector(point.side, offset)
          geo.beam(bed, top, 0.0058, 0.0058, 0x9f8584)
          const outside = point.side.clone().multiplyScalar(sign * 0.003)
          const base = foot.clone().add(outside).addScaledVector(point.n, -0.009)
          geo.beam(base, top.clone().add(outside), 0.0023, 0.0023, 0xff9d30, 'cable')
          geo.place('lamp', top.clone().addScaledVector(point.n, 0.001), point.n, [0.004, 0.0030, 0.004], 0xffbc53)
          geo.glow(foot.clone().addScaledVector(point.n, 0.0023), 0.028)
        }
      }
      if (i === towerA || i === towerB) {
        geo.beam(sideCable[0][i], sideCable[1][i], 0.0032, 0.0032, 0xffac37, 'cable')
        geo.beam(sideCable[0][i].clone().lerp(center, 0.28), sideCable[1][i].clone().lerp(center, 0.28), 0.0030, 0.0030, 0xd2944e)
      }
    }
    return deck
  }

  function addLane(kind: Transport, points: readonly Vector3[]) {
    if (points.length < 2) return
    const distances = trackDistances(points)
    const length = distances[distances.length - 1]
    if (length < 0.016) return
    // Start the replacement ferry mid-crossing so it is in view when the archive opens.
    const phase = kind === 'ferry' ? 0.25 : ((points[0].x * 211 + points[0].z * 97) % 1 + 1) % 1
    traffic.push({ kind, points, distances, length, phase, vehicles: kind === 'ferry' ? 1 : Math.min(4, Math.ceil(length / 0.17)) })
  }
}

function trackDistances(points: readonly Vector3[]) {
  const distances = [0]
  for (let i = 1; i < points.length; i++) distances.push(distances[i - 1] + points[i - 1].distanceTo(points[i]))
  return distances
}

function append(points: Vector3[], point: Vector3) {
  const last = points[points.length - 1]
  if (!last || last.distanceToSquared(point) > 1e-10) points.push(point)
}
