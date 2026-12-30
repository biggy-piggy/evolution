import { createNoise3D } from 'simplex-noise'

import type { Cell, Direction, Face, WorldMap } from '../world/types'

export type Vec3 = Direction
export type TerrainMap = Pick<WorldMap, 'seed' | 'seaLevel' | 'faces' | 'starts'> & {
  readonly cells: readonly Pick<Cell, 'id' | 'direction' | 'height' | 'moisture' | 'biome' | 'geology'>[]
}

export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
export const scale = (v: Vec3, k: number): Vec3 => [v[0] * k, v[1] * k, v[2] * k]
export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0],
]
export const subtract = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
export const unit = (v: Vec3): Vec3 => scale(v, 1 / (Math.hypot(...v) || 1))
export const clamp = (x: number) => Math.max(0, Math.min(1, x))
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t
export const mix = (a: Vec3, b: Vec3, t: number) => add(scale(a, 1 - t), scale(b, t))

export function smooth(a: number, b: number, value: number) {
  const x = clamp((value - a) / (b - a))
  return x * x * (3 - 2 * x)
}

export function randomFor(seed: string) {
  let state = 2166136261
  for (let i = 0; i < seed.length; i++) state = Math.imul(state ^ seed.charCodeAt(i), 16777619)
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let value = Math.imul(state ^ (state >>> 15), 1 | state)
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

function linear(channel: number) {
  const s = channel / 255
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}

export function rgb(hex: number): Vec3 {
  return [linear(hex >> 16), linear((hex >> 8) & 255), linear(hex & 255)]
}

const colors = {
  wetSand: rgb(0x9b865d), sand: rgb(0xd5b77b),
  fern: rgb(0x456627), moss: rgb(0x779336), pine: rgb(0x284824),
  savanna: rgb(0xb39443), ochre: rgb(0xc39553), mesa: rgb(0xc16b43),
  clay: rgb(0x7d4636), rock: rgb(0x68636a), brightRock: rgb(0x9c9084),
  snow: rgb(0xf1eddf), blueSnow: rgb(0x9aafbf),
}
const biomeColor: Record<Cell['biome'], Vec3> = {
  ocean: colors.wetSand, shallow: colors.wetSand, beach: colors.sand,
  grass: colors.savanna, forest: colors.fern, desert: colors.ochre, rock: colors.rock, snow: colors.blueSnow,
}

function cellColor(cell: TerrainMap['cells'][number]) {
  if (cell.geology !== 'red-sandstone') return biomeColor[cell.biome]
  return mix(colors.ochre, colors.mesa, smooth(0.038, 0.11, cell.height))
}

interface Patch {
  readonly face: Face
  readonly rows: readonly (readonly number[])[]
  readonly plane: Vec3
  readonly u: Vec3
  readonly v: Vec3
  readonly u2: number
  readonly uv: number
  readonly v2: number
}

export interface SurfaceSample {
  readonly position: Vec3
  readonly normal: Vec3
  readonly height: number
}

export interface Terrain {
  readonly positions: Float32Array
  readonly colors: Float32Array
  readonly normals: Float32Array
  readonly indices: Uint32Array
  readonly waterPositions: Float32Array
  readonly waterDepth: Float32Array
  readonly waterIndices: Uint32Array
  readonly sample: (direction: Vec3, nearCell: number) => SurfaceSample | undefined
}

function positionAt(positions: ArrayLike<number>, index: number): Vec3 {
  return [positions[index * 3], positions[index * 3 + 1], positions[index * 3 + 2]]
}

export function buildTerrain(world: TerrainMap): Terrain {
  const cells = new Map(world.cells.map(cell => [cell.id, cell]))
  const sandstone = (cell: TerrainMap['cells'][number]) => cell.geology === 'red-sandstone' ? 1 : cell.biome === 'desert' ? 0.62 : 0
  const camps = world.starts.flatMap(start => {
    const cell = cells.get(start.cellId)
    return cell ? [cell.direction] : []
  })
  const random = randomFor(world.seed + '/stone')
  const noise = createNoise3D(random)
  const detail = Math.max(1, Math.min(16, Math.ceil(Math.sqrt(180_000 / Math.max(1, world.faces.length)))))
  const positions: number[] = []
  const directions: number[] = []
  const heights: number[] = []
  const attributes: { base: Vec3; moisture: number; desert: number; snow: number }[] = []
  const indices: number[] = []
  const waterIndices: number[] = []
  const edgeVertices = new Map<string, number>()
  const patchesByCell = new Map<number, Patch[]>()

  for (const face of world.faces) {
    const [a, b, c] = face.map(id => cells.get(id))
    if (!a || !b || !c) continue
    const u = subtract(b.direction, a.direction)
    const v = subtract(c.direction, a.direction)
    const rows: number[][] = []
    const patch: Patch = { face, rows, plane: cross(u, v), u, v, u2: dot(u, u), uv: dot(u, v), v2: dot(v, v) }
    for (const id of face) {
      const patches = patchesByCell.get(id)
      if (patches) patches.push(patch)
      else patchesByCell.set(id, [patch])
    }

    for (let i = 0; i <= detail; i++) {
      const row: number[] = []
      for (let j = 0; j <= detail - i; j++) {
        const numerators = [detail - i - j, i, j]
        const weights = numerators.map(value => value / detail)
        const boundary = numerators.includes(0)
        const key = boundary ? face.map((id, k) => ({ id, w: numerators[k] }))
          .filter(part => part.w > 0).sort((p, q) => p.id - q.id)
          .map(part => part.id + ':' + part.w).join('/') : ''
        const existing = boundary ? edgeVertices.get(key) : undefined
        if (existing !== undefined) {
          row.push(existing)
          continue
        }

        const [wa, wb, wc] = weights
        const n = unit(add(add(scale(a.direction, wa), scale(b.direction, wb)), scale(c.direction, wc)))
        const [x, y, z] = n
        const raw = a.height * wa + b.height * wb + c.height * wc
        const moisture = a.moisture * wa + b.moisture * wb + c.moisture * wc
        const desert = sandstone(a) * wa + sandstone(b) * wb + sandstone(c) * wc
        const snow = (a.biome === 'snow' ? wa : 0) + (b.biome === 'snow' ? wb : 0) + (c.biome === 'snow' ? wc : 0)
        const land = raw - world.seaLevel
        const ridge = 1 - Math.abs(noise(x * 63, y * 63, z * 63))
        const strata = Math.sin(land * 355 + noise(x * 43, y * 43, z * 43) * 1.5)
        const envelope = smooth(0, 0.035, land) * smooth(0, 0.33, 1 - Math.max(...weights))
        const carving = noise(x * 103, y * 103, z * 103) * 0.0018
        const relief = (ridge ** 3 - 0.32) * lerp(0.003, 0.022, smooth(0.038, 0.12, land))
          + carving + desert * strata * 0.0035
        let nearCamp = 1
        for (const camp of camps) {
          const chordSquared = Math.max(0, 2 * (1 - dot(n, camp)))
          if (chordSquared < 0.063 ** 2) nearCamp = Math.min(nearCamp, smooth(0, 0.063, Math.sqrt(chordSquared)))
        }
        const height = Math.min(0.16, raw + envelope * relief * nearCamp)
        const index = heights.length
        heights.push(height)
        positions.push(...scale(n, 1 + height))
        directions.push(...n)
        const base = add(add(scale(cellColor(a), wa), scale(cellColor(b), wb)), scale(cellColor(c), wc))
        attributes.push({ base, moisture, desert, snow })
        row.push(index)
        if (boundary) edgeVertices.set(key, index)
      }
      rows.push(row)
    }

    function addTriangle(p: number, q: number, r: number) {
      indices.push(p, q, r)
      if (Math.min(heights[p], heights[q], heights[r]) <= world.seaLevel) waterIndices.push(p, q, r)
    }
    for (let i = 0; i < detail; i++) {
      for (let j = 0; j < detail - i; j++) {
        addTriangle(rows[i][j], rows[i + 1][j], rows[i][j + 1])
        if (j + i < detail - 1) addTriangle(rows[i + 1][j], rows[i + 1][j + 1], rows[i][j + 1])
      }
    }
  }

  const normals = new Float32Array(positions.length)
  for (let i = 0; i < indices.length; i += 3) {
    const p = indices[i], q = indices[i + 1], r = indices[i + 2]
    const origin = positionAt(positions, p)
    const normal = cross(subtract(positionAt(positions, q), origin), subtract(positionAt(positions, r), origin))
    for (const index of [p, q, r]) {
      normals[index * 3] += normal[0]
      normals[index * 3 + 1] += normal[1]
      normals[index * 3 + 2] += normal[2]
    }
  }
  const pigment = new Float32Array(positions.length)
  for (let i = 0; i < heights.length; i++) {
    const n = positionAt(directions, i)
    const [x, y, z] = n
    const h = heights[i] - world.seaLevel
    const normal = unit(positionAt(normals, i))
    normals.set(normal, i * 3)
    const cliff = 1 - clamp(dot(n, normal))
    const { base, moisture, desert, snow } = attributes[i]
    const grain = noise(x * 114, y * 114, z * 114)
    const growth = noise(x * 27, y * 27, z * 27)
    const strata = 0.5 + 0.5 * Math.sin(h * 490 + growth * 3)
    const fertile = mix(colors.moss, colors.pine, clamp(moisture * 0.83 + growth * 0.31))
    let color = mix(base, fertile, (1 - desert) * smooth(0.31, 0.71, moisture) * 0.63)
    color = mix(color, mix(colors.clay, colors.mesa, strata), desert * (0.32 + smooth(0.015, 0.19, cliff) * 0.62))
    color = mix(color, mix(colors.rock, colors.brightRock, strata * 0.76 + 0.1),
      (1 - desert) * Math.max(smooth(0.052, 0.43, cliff), smooth(0.07, 0.127, h) * 0.86))
    const snowLine = 0.113 - Math.max(0, Math.abs(y) - 0.33) * 0.067 + growth * 0.009
    const warmStone = desert * 0.96 + (1 - desert) * smooth(0.05, 0.7, moisture) * 0.16
    const latitude = world.seed === 'eyra' && y < 0 ? smooth(0.69, 0.94, -y) : smooth(0.13, 0.52, Math.abs(y))
    const alpine = smooth(snowLine - 0.006, snowLine + 0.013, h) * (1 - warmStone)
    const frost = Math.max(snow * (1 - warmStone), alpine) * latitude
    color = mix(color, mix(colors.blueSnow, colors.snow, 1 - smooth(0.18, 0.69, cliff)),
      frost * (1 - smooth(0.23, 0.66, cliff) * 0.66))
    color = mix(colors.sand, color, Math.max(smooth(0.001, 0.011, h), smooth(0.058, 0.25, cliff)))
    pigment.set(scale(color, 1 + grain * 0.13 + growth * 0.15), i * 3)
  }

  const terrainPositions = new Float32Array(positions)
  const waterRadius = 1 + world.seaLevel
  return {
    positions: terrainPositions, colors: pigment, normals, indices: new Uint32Array(indices),
    waterPositions: Float32Array.from(directions, value => value * waterRadius),
    waterDepth: Float32Array.from(heights, height => world.seaLevel - height),
    waterIndices: new Uint32Array(waterIndices),
    sample(direction, nearCell) {
      const n = unit(direction)
      for (const patch of patchesByCell.get(nearCell) ?? []) {
        const a = cells.get(patch.face[0])!.direction
        const denominator = dot(n, patch.plane)
        if (denominator <= 0) continue
        const point = subtract(scale(n, dot(a, patch.plane) / denominator), a)
        const pu = dot(point, patch.u), pv = dot(point, patch.v)
        const determinant = patch.u2 * patch.v2 - patch.uv * patch.uv
        const s = (patch.v2 * pu - patch.uv * pv) / determinant
        const t = (patch.u2 * pv - patch.uv * pu) / determinant
        if (s < -1e-8 || t < -1e-8 || s + t > 1 + 1e-8) continue

        const x = clamp(s) * detail, y = clamp(t) * detail
        const i = Math.min(Math.floor(x), detail - 1)
        const j = Math.min(Math.floor(y), detail - i - 1)
        const rows = patch.rows
        const upper = x - i + y - j > 1 + 1e-8 && i + j < detail - 1
        const p = positionAt(terrainPositions, upper ? rows[i + 1][j] : rows[i][j])
        const q = positionAt(terrainPositions, upper ? rows[i + 1][j + 1] : rows[i + 1][j])
        const r = positionAt(terrainPositions, rows[i][j + 1])
        const normal = unit(cross(subtract(q, p), subtract(r, p)))
        const radius = dot(p, normal) / dot(n, normal)
        return { position: scale(n, radius), normal, height: radius - 1 }
      }
      return undefined
    },
  }
}
