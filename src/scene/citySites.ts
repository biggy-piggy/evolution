import { Object3D, Vector3 } from 'three'
import type { Connection, Snapshot, Society } from '../sim/protocol'
import { tribes, type Cell, type TribeId, type WorldMap } from '../world/types'
import { CityGeometry, localSurface, radialOffset, surfaceAt, tangent } from './cityGeometry'
import { cityBlackout } from './planetWeather'
import { randomFor, rgb, type Terrain, type Vec3 } from './terrain'

export interface Stroll {
  readonly path: readonly Vector3[]
  readonly phase: number
  readonly speed: number
  readonly size: number
}

export interface CitySite {
  readonly tribe: TribeId
  readonly residents: readonly Stroll[]
  readonly animals: readonly Stroll[]
  readonly wild: boolean
}

export function cityEra(tick: number) {
  return Math.min(5, Math.max(0, Math.floor(tick / 3000)))
}

export function seaBand(seaLevel: number) {
  // At most a few terrain rebuilds per tide, with a conservative dry margin.
  return Math.ceil((seaLevel - 1e-8) / 0.003) * 0.003
}

export function hasRoadApproach(link: Connection, communities: Snapshot['communities']) {
  if (link.mode === 'road' || link.mode === 'bridge') return true
  return link.mode === 'ferry' && link.span.length >= 2
    && tradesAtPort(link.from, link.span[0]) && tradesAtPort(link.to, link.span[link.span.length - 1])

  function tradesAtPort(tribe: TribeId, landing: number) {
    const group = communities.find(community => community.tribeId === tribe)
    const society = group?.society
    return group !== undefined && group.population > 0 && society !== undefined && !society.mergedInto
      && society.port === landing && society.buildings.includes('port') && society.skills.includes('trade')
  }
}

function waterworksLayout(world: WorldMap, snapshot: Snapshot, society: Society) {
  const construction = society.waterworks
  const canal = society.buildings.includes('canal')
  const dam = society.buildings.includes('dam')
  if (!construction || (!canal && !dam) || construction.source === construction.outlet) return undefined

  const source = world.cells[construction.source], outlet = world.cells[construction.outlet]
  if (!source || !outlet) return undefined
  const weather = snapshot.weather
  const index = canal ? weather?.rivers.indexOf(source.id) ?? -1 : -1
  const wet = index >= 0 && (!weather?.outlets || weather.outlets[index] === outlet.id)
  return { source, outlet, canal, dam, wet }
}

function density(population: number) {
  return population >= 800 ? 2 : population >= 230 ? 1 : 0
}

export function siteLayoutKey(world: WorldMap, snapshot: Snapshot) {
  const links = snapshot.links?.filter(link => link.mode !== 'trail')
    .map(link => [link.mode, link.path, link.span, hasRoadApproach(link, snapshot.communities)])
  const sites = snapshot.communities.map(group => {
    const society = group.society
    if (!society || group.population <= 0 || society.mergedInto) return [group.tribeId, null]
    const works = waterworksLayout(world, snapshot, society)
    return [group.tribeId, society.home, society.buildings.join(','), society.port,
      society.buildings.includes('city') ? density(group.population) : 0,
      works && [works.source.id, works.outlet.id, works.wet], cityBlackout(snapshot, group.tribeId, society.home, society.port)]
  })
  return JSON.stringify([cityEra(snapshot.tick) < 3, links, sites])
}

const roofColors = [0x9b5438, 0xbc7549, 0x7d523e, 0xcea66a]
const masonry = [0xd4b68b, 0xbc9a76, 0xe7d2a4, 0xac977d]
const glass = [0x456470, 0x66838c, 0x546471, 0x85969a]

export function buildCitySites(world: WorldMap, sample: Terrain['sample'], snapshot: Snapshot) {
  const geo = new CityGeometry()
  const sites: CitySite[] = []
  const occupied: { direction: Vector3; radius: number }[] = []
  const origin = new Object3D()
  const corridors = (snapshot.links ?? []).filter(link => hasRoadApproach(link, snapshot.communities)).flatMap(link =>
    link.path.slice(1).flatMap((b, i) => {
      const first = world.cells[link.path[i]], last = world.cells[b]
      return first && last ? [corridor(first, last, 0.006)] : []
    }))

  for (const group of snapshot.communities) {
    const society = group.society
    const home = society && world.cells[society.home]
    if (!society || !home || group.population <= 0 || society.mergedInto) continue
    geo.electrified = !cityBlackout(snapshot, group.tribeId, society.home, society.port)
    // Use a fixed placement shoreline per site. The ocean can cover buildings
    // during a flood without reordering plots or moving the whole neighborhood.
    const sea = Math.min(world.seaLevel, home.height - 0.004)
    const has = (building: (typeof society.buildings)[number]) => society.buildings.includes(building)
    const random = randomFor(`${world.seed}/city/${group.tribeId}/${home.id}`)
    const phase = random() * Math.PI * 2
    const direction = new Vector3(...home.direction)
    const east = tangent(direction, new Vector3())
    const north = new Vector3().crossVectors(east, direction)
    const clan = Number.parseInt(tribes[group.tribeId].color.slice(1), 16)
    const urban = has('city') || has('town')
    const settled = urban || has('village')
    const extent = has('city') ? 0.066 : urban ? 0.057 : settled ? 0.038 : 0.025
    const residents: Stroll[] = []
    const animals: Stroll[] = []
    const works = waterworksLayout(world, snapshot, society)
    const throughTown = corridors.filter(edge => edge.start.distanceToSquared(direction) < 0.28 ** 2
      || edge.end.distanceToSquared(direction) < 0.28 ** 2)
    if (works) throughTown.push(corridor(works.source, works.outlet, works.dam ? 0.017 : 0.007))
    const port = has('port') && society.port !== undefined ? world.cells[society.port] : undefined
    const portCenter = port && new Vector3(...port.direction)

    function point(x: number, z: number) {
      return radialOffset(direction, east, north, x, z)
    }

    function dry(n: Vector3, slope = 0.65) {
      const ground = localSurface(world, sample, n, home!)
      if (!ground || ground.height < sea + 0.0007 || n.dot(new Vector3(...ground.normal)) < slope) return undefined
      return ground
    }

    function plot(inner: number, outer: number, radius: number, draped = false) {
      for (let i = 0; i < 104; i++) {
        const angle = phase + i * 2.39996323
        const reach = Math.sqrt(i / 103) * (outer - inner) + inner
        const n = point(reach * Math.cos(angle), reach * Math.sin(angle))
        if (portCenter && n.distanceToSquared(portCenter) < (0.017 + radius) ** 2) continue
        if (occupied.some(other => other.direction.distanceToSquared(n) < (other.radius + radius) ** 2)) continue
        if (throughTown.some(edge => corridorDistance(n, edge) < (radius + edge.width) ** 2)) continue
        const ground = dry(n, draped ? 0.68 : 0.76)
        if (!ground) continue
        // Check the whole footprint for coastlines and sharp terrain breaks.
        const rim = [east, north].flatMap(axis => [-1, 1].map(side => dry(n.clone().addScaledVector(axis, radius * side).normalize())))
        if (rim.some(edge => !edge || (!draped && Math.abs(edge.height - ground.height) > radius * 0.49))) continue
        occupied.push({ direction: n, radius })
        origin.position.set(...ground.position)
        origin.quaternion.setFromUnitVectors(origin.up.set(0, 1, 0), n)
        origin.rotateY(phase + (settled ? Math.PI * 0.5 * (i % 4) : i))
        if (settled && radius < 0.014 && !draped)
          geo.shadow(origin.position.clone().addScaledVector(n, 0.001), radius * 2.8, radius * 2.6)
        return true
      }
      return false
    }

    if (!settled && (has('camp') || has('hearth') || has('hut'))) {
      if (plot(0, extent, 0.008)) {
        geo.local('hearth', origin, [0, 0, 0], [0.010, 0.010, 0.010], 0xffffff)
        if (has('hearth')) geo.local('flame', origin, [0, 0.002, 0], [0.010, 0.015, 0.010], 0xffffff)
        else geo.local('box', origin, [0, 0.0008, 0], [0.007, 0.0016, 0.004], 0x6b513d, 0.6)
      }
    }

    function house(width: number, height: number, depth: number, variant: number) {
      const wall = masonry[variant % masonry.length]
      geo.local('box', origin, [0, height * 0.32 - 0.0004, 0], [width * 0.95, height * 1.34, depth * 0.95], wall)
      const roof = roofColors[variant % roofColors.length]
      if (urban && variant % 4 === 3) {
        geo.local('box', origin, [0, height, 0], [width * 1.06, 0.0014, depth * 1.07], roof)
        geo.local('box', origin, [width * 0.18, height + 0.0015, -depth * 0.18], [width * 0.35, 0.003, depth * 0.40], 0x8e8071)
      } else {
        geo.local('roof', origin, [0, height * 0.98, 0], [width * 1.10, height * 0.56, depth * 1.12], roof)
        if (urban && variant % 3 === 0)
          geo.local('box', origin, [0, height * 1.51, 0], [0.0011, 0.0012, depth * 1.12], 0x805444)
      }
      geo.local('box', origin, [0, height * 0.2, depth * 0.478], [width * 0.24, height * 0.57, 0.0006], 0x48363a)
      geo.local('box', origin, [-width * 0.27, height * 0.56, depth * 0.479], [width * 0.20, height * 0.24, 0.0006], 0x705240)
      if (urban) {
        for (const sign of [-1, 1]) {
          for (const x of [-0.27, 0.27]) geo.local('lamp', origin, [width * x, height * 0.61, depth * 0.49 * sign],
            [width * 0.21, height * 0.23, 0.0011], 0xffa844)
          geo.local('lamp', origin, [width * 0.49 * sign, height * 0.59, depth * 0.14],
            [0.0012, height * 0.20, depth * 0.28], 0xffb252)
        }
        geo.glow(origin.position.clone().setLength(origin.position.length() + 0.0025), width * 2.0)
      }
    }

    if (has('hut') || settled) {
      const count = has('city') ? 19 : urban ? 13 : settled ? 7 : 3
      for (let i = 0; i < count; i++) {
        if (!plot(has('city') ? 0.033 : urban ? 0.015 : 0.009, extent + 0.010, settled ? 0.0065 : 0.007)) break
        if (settled) house(0.007 + random() * 0.004, 0.005 + random() * (urban ? 0.013 : 0.006), 0.009, i)
        else geo.local('shelter', origin, [0, 0, 0], [0.014, 0.015, 0.014], 0xffffff)
      }
    }
    if (has('granary') && plot(0.017, extent, 0.010)) {
      house(0.016, 0.011, 0.013, 3)
      geo.local('cylinder', origin, [0.005, 0.013, -0.003], [0.003, 0.006, 0.003], 0xd4ae69)
    }

    if (has('town') && !has('city') && plot(0.006, 0.042, 0.013)) {
      geo.local('box', origin, [0, 0.002, 0], [0.024, 0.006, 0.022], 0xaa9071)
      house(0.018, 0.016, 0.016, 2)
      geo.local('box', origin, [-0.006, 0.026, -0.004], [0.006, 0.024, 0.006], 0xdbc29d)
      geo.local('cone', origin, [-0.006, 0.041, -0.004], [0.008, 0.010, 0.008], 0x854934)
      geo.local('box', origin, [0.006, 0.027, 0.004], [0.001, 0.016, 0.001], 0x615241)
      geo.local('box', origin, [0.009, 0.033, 0.004], [0.007, 0.004, 0.0007], clan)
    }

    if (has('city')) {
      for (let i = 0; i < 19 + density(group.population) * 4; i++) {
        const variant = i % 6
        const landmark = i === 0 || i === 4
        const short = variant === 1 || variant === 5
        const width = (short ? 0.0115 : 0.0071) + random() * 0.0038
        const depth = 0.007 + random() * (variant === 2 ? 0.007 : 0.003)
        const radius = Math.hypot(width, depth) * 0.5 + 0.0008
        if (!plot(landmark ? 0.012 : 0.006, landmark ? 0.045 : extent + 0.006, radius)) continue
        const height = landmark ? 0.059 + random() * 0.027
          : short ? 0.014 + random() * 0.013 : 0.024 + random() * 0.026
        const tint = variant === 2 ? 0x9a8b7b : glass[variant % glass.length]
        const base = Math.min(height * 0.24, 0.009)
        const step = variant === 0 || variant === 3 ? 0.72 : 0.95
        const top = height * (step < 0.9 ? 0.72 : 1)
        geo.local('box', origin, [0, base / 2 - 0.002, 0],
          [width * 1.10, base + 0.004, depth * 1.10], 0x827565)
        geo.local('lamp', origin, [width * 0.20, base * 0.53, depth * 0.565],
          [width * 0.37, base * 0.44, 0.0007], 0xffae4a)
        towerBlock(width, depth, base - 0.00008, top, tint, landmark ? 0xffb45c : 0xff9f40)
        if (step < 0.9) towerBlock(width * step, depth * step, top, height, tint, 0xffb66a)
        const capWidth = width * step
        const capDepth = depth * step
        geo.local('box', origin, [0, height + 0.0007, 0], [capWidth * 1.03, 0.0015, capDepth * 1.03], 0x93908d)
        if (variant === 2) {
          geo.local('roof', origin, [0, height, 0], [capWidth, 0.006, capDepth], 0x884f3e)
        } else if (landmark || variant === 3) {
          geo.local('box', origin, [0, height + 0.0027, 0], [capWidth * 0.61, 0.0055, capDepth * 0.65], 0xb9a391)
          geo.local('box', origin, [0, height + 0.009, 0], [0.00095, 0.012, 0.00095], 0x9a8c81)
          geo.local('lamp', origin, [0, height + 0.015, 0], [0.0022, 0.0024, 0.0022], 0xffa832)
        }
        geo.glow(origin.position.clone().setLength(origin.position.length() + 0.0025), width * 2.6)
      }
    }

    function towerBlock(width: number, depth: number, bottom: number, top: number, tint: number, night: number) {
      const height = top - bottom, y = (bottom + top) * 0.5
      geo.local('box', origin, [0, y, 0], [width, height, depth], tint)
      for (const sign of [-1, 1]) {
        geo.facade(origin, [0, y, sign * (depth / 2 + 0.0001)], width * 0.87, height * 0.91, night, sign > 0 ? 0 : Math.PI)
        geo.facade(origin, [sign * (width / 2 + 0.0001), y, 0], depth * 0.87, height * 0.91, night, sign * Math.PI / 2)
      }
    }

    if (has('field')) {
      for (let i = 0; i < (urban ? 4 : 3); i++) {
        if (!plot(extent * 0.72, Math.max(0.052, extent + 0.023), 0.012, true)) break
        // Each furrow is a narrow, subdivided ribbon to follow the actual terrain.
        const soil = rgb(i % 2 ? 0x806039 : 0x937145)
        const crop = rgb(i % 2 ? 0xb5ab48 : 0x849b45)
        for (let row = -4; row <= 4; row++) {
          const x = row * 0.00235
          furrow(x, 0.00240, 0.0009, soil)
          furrow(x, 0.00144, 0.00155, crop)
        }
      }
    }

    function furrow(x: number, width: number, lift: number, color: Vec3) {
      let previous: [Vector3, Vector3] | undefined
      for (let i = 0; i <= 6; i++) {
        const z = (i - 3) * 0.0032
        const limits = [-1, 1].map(side => {
          const n = new Vector3((x + side * width / 2) * 0.83, 0, z).applyQuaternion(origin.quaternion)
            .add(origin.position).normalize()
          const ground = dry(n)
          return ground && n.multiplyScalar(1 + ground.height + lift)
        })
        const [left, right] = limits
        if (left && right && previous) geo.ribbon(previous[0], previous[1], left, right, color)
        previous = left && right ? [left, right] : undefined
      }
    }

    if (has('plant') && plot(extent * 0.55, extent + 0.024, 0.017)) {
      geo.local('box', origin, [0, 0.003, 0], [0.024, 0.009, 0.017], 0x7c8683)
      geo.local('roof', origin, [0, 0.007, 0], [0.025, 0.005, 0.0175], 0x56636b)
      for (const x of [-0.008, 0.008]) {
        geo.local('cylinder', origin, [x, 0.012, -0.008], [0.008, 0.023, 0.008], 0xb5a9a0)
        geo.local('cylinder', origin, [x, 0.024, -0.008], [0.009, 0.003, 0.009], 0x4e5658)
        geo.local('lamp', origin, [x, 0.008, 0.0089], [0.002, 0.001, 0.001], 0xffcc71)
      }
    }

    if (port) {
      addPier(world, sample, geo, port, world.seaLevel, origin, portPassage(snapshot.links, port.id), corridors)
    }

    if (works) addWaterworks(sample, geo, works, origin)

    function stroll(index: number, inner: number, outer: number, animal: boolean) {
      const angle = phase + index * 2.39996323
      const center = point(inner + (outer - inner) * (0.5 + 0.5 * Math.sin(index * 3.48)), 0)
        .applyAxisAngle(direction, angle)
      const routeEast = tangent(center, new Vector3())
      const routeNorth = new Vector3().crossVectors(routeEast, center)
      const path: Vector3[] = []
      for (let i = 0; i < 8; i++) {
        const bearing = i / 8 * Math.PI * 2
        const n = radialOffset(center, routeEast, routeNorth, Math.cos(bearing) * 0.005, Math.sin(bearing) * 0.0034)
        if (occupied.some(other => other.direction.distanceToSquared(n) < (other.radius + 0.0018) ** 2)) return undefined
        const ground = dry(n)
        if (!ground) return undefined
        path.push(new Vector3(...ground.position))
      }
      return { path, phase: random(), speed: 0.063 + random() * 0.038,
        size: animal ? 0.010 + random() * 0.007 : 0.009 + random() * 0.003 }
    }

    const wild = !has('pasture')
    const graze = !wild || (cityEra(snapshot.tick) < 3 && ['grass', 'forest', 'snow'].includes(home.biome))
    for (let i = 0; i < 28 && residents.length < (urban ? 7 : 5); i++) {
      const person = stroll(i, 0.009, extent + 0.012, false)
      if (person) residents.push(person)
    }
    if (graze) {
      for (let i = 0; i < 20 && animals.length < (wild ? 3 : 5); i++) {
        const animal = stroll(i + 11, extent + 0.009, extent + 0.063, true)
        if (animal) animals.push(animal)
      }
      if (!wild) {
        for (const animal of animals) {
          const post = animal.path[0]
          geo.place('box', post.clone().multiplyScalar(1.002), post.clone().normalize(), [0.0011, 0.004, 0.0011], 0x70583c)
        }
      }
    }
    sites.push({ tribe: group.tribeId, residents, animals, wild })
  }
  return { geo, sites }
}

function corridor(from: Cell, to: Cell, width: number) {
  const start = new Vector3(...from.direction), end = new Vector3(...to.direction)
  const delta = end.clone().sub(start)
  return { start, end, delta, length: delta.lengthSq(), width }
}

type Corridor = ReturnType<typeof corridor>
const probe = new Vector3()
function corridorDistance(point: Vector3, edge: Corridor) {
  probe.subVectors(point, edge.start)
  const t = Math.max(0, Math.min(1, probe.dot(edge.delta) / (edge.length || 1)))
  return probe.addScaledVector(edge.delta, -t).lengthSq()
}

export function portPassage(links: Snapshot['links'], port: number) {
  const passage = links?.find(link => link.span[0] === port || link.span.at(-1) === port)
  return {
    water: passage?.span[0] === port ? passage?.span[1] : passage?.span.at(-2),
    bridge: passage?.mode === 'bridge',
  }
}

export function pierLayout(world: WorldMap, sample: Terrain['sample'], port: Cell, sea: number,
  passage: ReturnType<typeof portPassage>) {
  const land = new Vector3(...port.direction)
  const wet = (passage.water === undefined ? undefined : world.cells[passage.water])
    ?? port.neighbors.map(id => world.cells[id]).filter(cell => cell && cell.height <= sea)
      .sort((a, b) => b.height - a.height)[0]
  if (!wet) return
  const channel = new Vector3(...wet.direction)
  const along = channel.clone().sub(land).projectOnPlane(land).normalize()
  const pierSide = new Vector3().crossVectors(land, along).normalize()
  const height = (point: Vector3) => (localSurface(world, sample, point, port)
    ?? localSurface(world, sample, point, wet))?.height
  const preferred = locate(passage.bridge ? 0.026 : 0, 0.026)
  if (!passage.bridge || wetBerth(preferred)) return preferred
  // A fixed lateral shift can place a pier on the bank of a narrow channel.
  for (const shift of [-0.026, 0.013, -0.013, 0]) {
    for (const length of [0.026, 0.012]) {
      const pier = locate(shift, length)
      if (wetBerth(pier)) return pier
    }
  }
  return preferred

  function wetBerth(pier: ReturnType<typeof locate>) {
    return (height(pier.berth) ?? Infinity) < sea
  }

  function locate(shift: number, length: number) {
    const shore = land.clone().addScaledVector(pierSide, shift).normalize()
    const water = channel.clone().addScaledVector(pierSide, shift).normalize()
    const at = shore.clone(), previous = shore.clone()
    for (let i = 0; i <= 30; i++) {
      at.lerpVectors(shore, water, i / 30).normalize()
      if ((height(at) ?? Infinity) <= sea + 0.001) break
      previous.copy(at)
    }
    const ground = height(previous)
    const start = previous.multiplyScalar(1 + Math.max(ground ?? sea, sea + 0.003))
    const end = at.clone().addScaledVector(along, length).normalize().multiplyScalar(1 + sea + 0.0042)
    const berth = end.clone().normalize().addScaledVector(along, 0.010).normalize()
    return { shore, pierSide, along, start, end, berth, wet }
  }
}

function addPier(world: WorldMap, sample: Terrain['sample'], geo: CityGeometry, port: Cell, sea: number, origin: Object3D,
  passage: ReturnType<typeof portPassage>, corridors: readonly Corridor[]) {
  const pier = pierLayout(world, sample, port, sea, passage)
  if (!pier) return
  const { shore, pierSide, along, start, end } = pier
  geo.beam(start, end, 0.012, 0.0033, 0x997251)
  geo.orient(origin, end, along)
  geo.local('box', origin, [0, -0.001, 0], [0.040, 0.0035, 0.008], 0x9e836c)
  for (const x of [-0.017, -0.009, 0, 0.009, 0.017]) {
    geo.local('box', origin, [x, -0.005, -0.001], [0.0027, 0.018, 0.0027], 0x674f42)
    geo.local('box', origin, [x, 0.0024, -0.0025], [0.0016, 0.006, 0.0016], 0x82716b)
    geo.local('lamp', origin, [x, 0.0056, -0.0025], [0.0028, 0.0025, 0.0028], 0xffa43d)
    const lamp = new Vector3(x, 0.0018, -0.0025).applyQuaternion(origin.quaternion).add(origin.position)
    geo.glow(lamp, 0.021)
  }
  for (const x of [-0.012, 0.010]) {
    geo.local('box', origin, [x, 0.0007, 0.002], [0.003, 0.003, 0.003], 0xa9643e)
    const moored = new Vector3(x * 1.20, -0.0034, 0.009).applyQuaternion(origin.quaternion).add(origin.position)
    geo.local('moored', origin, [x * 1.20, -0.0034, 0.009], [0.009, 0.009, 0.009], 0xffffff, Math.PI / 2)
    geo.glow(moored, 0.008, 0xffab50)
  }

  for (let i = 0; i < 14; i++) {
    const x = (Math.floor(i / 2) + 1) * (i % 2 ? -0.007 : 0.007)
    const n = shore.clone().addScaledVector(pierSide, x).addScaledVector(along, -0.006 - (i % 3) * 0.009).normalize()
    if (corridors.some(edge => corridorDistance(n, edge) < 0.011 ** 2)) continue
    const ground = localSurface(world, sample, n, port)
    if (!ground || ground.height < sea + 0.002 || n.dot(new Vector3(...ground.normal)) < 0.81) continue
    if (i > 8) break
    geo.orient(origin, new Vector3(...ground.position), along)
    const width = i % 2 === 0 ? 0.011 : 0.008
    const height = 0.006 + (i % 3) * 0.003
    geo.shadow(origin.position.clone().addScaledVector(n, 0.001), width * 2, 0.017)
    geo.local('box', origin, [0, height / 2 - 0.001, 0], [width, height + 0.002, 0.0095], masonry[i % masonry.length])
    geo.local('roof', origin, [0, height, 0], [width * 1.08, 0.0045, 0.0103], roofColors[i % roofColors.length])
    for (const j of [-1, 1]) geo.local('lamp', origin, [j * width * 0.22, height * 0.44, 0.005], [0.0023, 0.0027, 0.0013], 0xffa840)
    geo.glow(origin.position.clone().addScaledVector(n, 0.0022), 0.022)
  }
}

function addWaterworks(sample: Terrain['sample'], geo: CityGeometry,
  works: NonNullable<ReturnType<typeof waterworksLayout>>, origin: Object3D) {
  const { source, outlet, canal, dam, wet } = works
  const a = new Vector3(...source.direction), b = new Vector3(...outlet.direction)
  const forward = b.clone().sub(a).normalize()
  let previous: Vector3 | undefined
  for (let i = 0; i <= 10; i++) {
    const t = 0.08 + i * 0.084
    const n = a.clone().lerp(b, t).normalize()
    const ground = surfaceAt(sample, n, source, outlet)
    const height = ground?.height ?? source.height + (outlet.height - source.height) * t
    const position = n.multiplyScalar(1 + height + 0.0017)
    if (canal && previous) {
      const side = new Vector3().crossVectors(position, forward).normalize().multiplyScalar(0.004)
      geo.beam(previous, position, 0.0085, 0.0021, wet ? 0x298f9e : 0x8c7661)
      for (const sign of [-1, 1]) geo.beam(previous.clone().addScaledVector(side, sign),
        position.clone().addScaledVector(side, sign), 0.0014, 0.0034, 0xbba687)
    }
    if (dam && i === 4) {
      geo.orient(origin, position, forward)
      geo.local('box', origin, [0, 0.001, 0], [0.036, 0.015, 0.006], 0xa2a39b)
      geo.local('box', origin, [0, 0.009, 0], [0.038, 0.002, 0.009], 0xd2c6ac)
      for (const x of [-0.012, -0.006, 0, 0.006, 0.012]) {
        geo.local('box', origin, [x, 0.002, 0.0035], [0.003, 0.012, 0.003], 0x656c69)
        geo.local('lamp', origin, [x, 0.0105, 0], [0.0014, 0.0015, 0.0014], 0xffd286)
      }
    }
    previous = position
  }
}
