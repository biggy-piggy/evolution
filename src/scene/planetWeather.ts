import { DataTexture, LinearFilter, RepeatWrapping } from 'three'
import { capturedCity, capturedRoute } from '../sim/cityPower'
import { crisisBlackout } from '../sim/crisisSite'
import type { ClimateView, Connection, Snapshot, Society, Weather } from '../sim/protocol'
import type { Cell, TribeId, WorldMap } from '../world/types'
import type { Placement } from './inhabitants'
import { clamp, dot, mix, smooth, unit, type Terrain, type Vec3 } from './terrain'

const columns = 128
const rows = 64
const directions: Vec3[] = Array.from({ length: columns * rows }, (_, i) => {
  const longitude = ((i % columns + 0.5) / columns - 0.5) * 2 * Math.PI
  const latitude = ((Math.floor(i / columns) + 0.5) / rows - 0.5) * Math.PI
  const ring = Math.cos(latitude)
  return [ring * Math.cos(longitude), Math.sin(latitude), ring * Math.sin(longitude)]
})

function pack(weather: Weather) {
  return [weather.rain, weather.snow, (weather.temperature + 55) / 110]
    .map(value => Math.round(clamp(value) * 255))
}

export function sameCells(a?: readonly (number | null)[], b?: readonly (number | null)[]) {
  return a === b || (a !== undefined && b !== undefined && a.length === b.length && a.every((id, i) => id === b[i]))
}

export function stormCenters(world: WorldMap, regions: readonly number[]) {
  const claimed = regions.map(id => world.cells[id]).filter(cell => cell !== undefined)
  return claimed.map(center => {
    let best = center
    let bestScore = -Infinity
    for (const cell of world.cells) {
      if (cell.height <= 0.001) continue
      const alignment = dot(center.direction, cell.direction)
      if (alignment < 0.90 || claimed.some(other => dot(other.direction, cell.direction) > alignment)) continue
      const score = alignment + Math.min(cell.height, 0.076) * 0.48
      if (score <= bestScore) continue
      best = cell
      bestScore = score
    }
    return best.id
  })
}

export function makeClimateAtlas(world: WorldMap) {
  const cells = new Map(world.cells.map(cell => [cell.id, cell]))
  const pixels = new Uint8Array(directions.length * 4)
  const texture = new DataTexture(pixels, columns, rows)
  texture.wrapS = RepeatWrapping
  texture.magFilter = LinearFilter
  texture.minFilter = LinearFilter
  texture.needsUpdate = true
  const nearest = new Uint32Array(directions.length)
  const proximity = new Uint8Array(directions.length)
  let ids: readonly number[] = []
  let previous: readonly number[] = []
  let previousRegions: ClimateView['regions'] | undefined

  return {
    texture,
    update(weather: ClimateView) {
      // The global climate covers snapshots with no regional samples.
      if (weather.regions.length && weather.regions === previousRegions) return
      previousRegions = weather.regions
      const regions = weather.regions.filter(region => cells.has(region.cellId))
      const centers = regions.map(region => region.cellId)
      const palette = (regions.length ? regions : [weather]).flatMap(pack)
      const moved = !sameCells(ids, centers)
      if (!moved && sameCells(previous, palette)) return
      if (moved) {
        const normals = centers.map(id => cells.get(id)!.direction)
        const storms = stormCenters(world, centers).map(id => cells.get(id)!.direction)
        for (const [i, direction] of directions.entries()) {
          let best = -Infinity
          let index = 0
          for (const [j, center] of normals.entries()) {
            const similarity = dot(direction, center)
            if (similarity > best) {
              index = j
              best = similarity
            }
          }
          nearest[i] = index
          // A storm core and its soft edge occupy only part of the climate region.
          proximity[i] = storms.length
            ? Math.round(smooth(0.972, 0.998, dot(direction, storms[index])) * 255)
            : 0
        }
        ids = centers
      }
      for (let i = 0; i < nearest.length; i++) {
        const source = nearest[i] * 3
        const pixel = i * 4
        pixels[pixel] = palette[source]
        pixels[pixel + 1] = palette[source + 1]
        pixels[pixel + 2] = palette[source + 2]
        pixels[pixel + 3] = proximity[i]
      }
      previous = palette
      texture.needsUpdate = true
    },
  }
}

interface Clearing {
  readonly cell: Cell
  readonly radius: number
}

const clearingRadii = new Map([
  ['hut', 0.016], ['village', 0.043], ['field', 0.050], ['pasture', 0.042],
  ['town', 0.067], ['city', 0.078],
])

export function settlementClearings(world: WorldMap, snapshot: Snapshot): readonly Clearing[] {
  const byCell = new Map<number, number>()
  const clear = (id: number, building: string) => {
    const radius = clearingRadii.get(building)
    if (radius && radius > (byCell.get(id) ?? 0)) byCell.set(id, radius)
  }
  for (const { kind, cellId } of snapshot.events) {
    if (kind.startsWith('build-')) clear(cellId, kind.slice(6))
  }
  for (const { society, population } of snapshot.communities) {
    if (!society || society.mergedInto || population <= 0) continue
    for (const building of society.buildings) clear(society.home, building)
  }

  return [...byCell].sort(([a], [b]) => a - b).flatMap(([id, radius]) => {
    const cell = world.cells[id]
    return cell ? [{ cell, radius }] : []
  })
}

export function sameClearings(a: readonly Clearing[], b: readonly Clearing[]) {
  return a.length === b.length && a.every(({ cell, radius }, i) => cell === b[i].cell && radius === b[i].radius)
}

export function clearSettlementPlants(items: readonly Placement[], clearings: readonly Clearing[]) {
  if (!clearings.length) return items
  const kept = items.filter(item => {
    const direction = unit(item.position)
    return clearings.every(({ cell, radius }) => dot(cell.direction, direction) < 1 - (radius + item.size * 0.2) ** 2 / 2)
  })
  return kept.length === items.length ? items : kept
}

export function cityBlackout(snapshot: Snapshot, tribeId: TribeId, home: number, port?: number) {
  return capturedCity(snapshot.automation, tribeId, home) || crisisBlackout(snapshot.crises, tribeId, home, port)
}

export function routeBlackout(snapshot: Snapshot, link: Connection) {
  return capturedRoute(snapshot.automation, link) || crisisBlackout(snapshot.crises, link.from, link.path[0], link.span[0])
    || crisisBlackout(snapshot.crises, link.to, link.path.at(-1)!, link.span.at(-1))
}

function generatesPower(society?: Society) {
  return society && (society.nuclear === 'operating'
    || society.buildings.includes('plant')
    || (society.buildings.includes('dam') && society.skills.includes('power')))
}

export function hasElectricity(snapshot: Snapshot) {
  return snapshot.communities.some(({ society }) => generatesPower(society))
    || snapshot.events.some(event => event.kind === 'build-dam' || event.kind === 'build-plant')
}

export const eveningLightSlots = 12

export function eveningSources(world: WorldMap, snapshot: Snapshot, sample: Terrain['sample']) {
  if (!snapshot.weather || !hasElectricity(snapshot)) return []
  const sources = new Map<number, { direction: Vec3; intensity: number }>()
  const powered = new Set<string>()
  const address = (tribeId: TribeId, home: number) => `${tribeId}/${home}`
  function add(id: number, intensity: number, toward?: number) {
    const cell = world.cells[id]
    if (!cell) return
    const old = sources.get(id)
    if (old && Math.abs(old.intensity) >= Math.abs(intensity) && (old.intensity > 0 || intensity < 0)) return

    let direction = cell.direction
    const sea = snapshot.seaLevel
    const wet = toward === undefined
      ? cell.neighbors.map(neighbor => world.cells[neighbor]).find(neighbor => neighbor.height <= sea)
      : world.cells[toward]
    if (intensity > 0 && wet && wet.height < sea && cell.height > sea) {
      // Anchor the spill and its reflection at the actual waterline rather than the cell center.
      let land = 0, water = 1
      for (let i = 0; i < 7; i++) {
        const t = (land + water) * 0.5
        const n = unit(mix(cell.direction, wet.direction, t))
        const ground = sample(n, cell.id) ?? sample(n, wet.id)
        const height = ground?.height ?? cell.height + (wet.height - cell.height) * t
        if (height > sea + 0.0007) land = t
        else water = t
      }
      direction = unit(mix(cell.direction, wet.direction, land))
    }
    sources.set(id, { direction, intensity })
  }

  for (const { tribeId, society, population } of snapshot.communities) {
    if (!society || society.mergedInto || population <= 0 || cityBlackout(snapshot, tribeId, society.home, society.port)) continue
    const { buildings, home, port } = society
    if (!buildings.includes('town') && !buildings.includes('city') && !buildings.includes('plant')) continue
    // Nearby towns can share the evening, with the brightest wash at powered sites.
    const connected = generatesPower(society)
    if (connected) powered.add(address(tribeId, home))
    const power = connected ? (buildings.includes('city') ? 1 : 0.74) : 0.24
    add(home, -power)
    if (port !== undefined && buildings.includes('port')) add(port, power * 0.88)
  }

  for (const link of snapshot.links ?? []) {
    const { from, to, mode, span, path } = link
    if (mode !== 'bridge' || span.length < 2 || routeBlackout(snapshot, link)) continue
    if (!powered.has(address(from, path[0])) && !powered.has(address(to, path.at(-1)!))) continue
    add(span[0], 0.93, span[1])
    add(span[span.length - 1], 0.93, span[span.length - 2])
  }

  return [...sources.values()].slice(0, eveningLightSlots)
}
