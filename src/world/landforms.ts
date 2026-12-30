import { createNoise3D } from 'simplex-noise'
import { randomStream } from './random'
import type { Biome, Cell, Direction } from './types'

type Surface = Pick<Cell, 'height' | 'moisture' | 'biome' | 'geology'>
type Field = (u: number, v: number, coast: number, hills: number) => {
  height: number
  rain: number
  frost: number
  sandstone?: number
}

function smooth(a: number, b: number, value: number): number {
  const t = Math.max(0, Math.min(1, (value - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

function oval(u: number, v: number, x: number, y: number, width: number, depth: number): number {
  return Math.hypot((u - x) / width, (v - y) / depth)
}

function mound(u: number, v: number, x: number, y: number, width: number, depth: number): number {
  return Math.exp(-(oval(u, v, x, y, width, depth) ** 2))
}

function archipelago(shift: number, scale: number): Field {
  return (u, v, coast, hills) => {
    const islands = Math.max(
      mound(u, v, -0.46, 0.26, 0.35, 0.37),
      mound(u, v, 0.21, 0.46 + shift, 0.37, 0.24),
      mound(u, v, 0.43, -0.25, 0.27, 0.38),
      mound(u, v, -0.31 + shift, -0.47, 0.30, 0.25),
      0.72 * mound(u, v, 0.05, -0.16, 0.18, 0.22),
      0.67 * mound(u, v, -0.06, 0.74, 0.17, 0.19),
    )
    const coastField = islands - 0.43 + 0.075 * coast
    const shelf = coastField * (coastField < 0 ? 0.046 : 0.116)
      - 0.041 * smooth(0.73, 1, Math.hypot(u, v)) * (1 - smooth(-0.15, 0.0, coastField))
    const volcano = 0.112 * mound(u, v, -0.51, 0.31, 0.106, 0.12)
      + 0.051 * mound(u, v, 0.47, -0.32, 0.095, 0.16)
    return {
      height: shelf + volcano * scale + hills * 0.007,
      rain: 0.66 + 0.11 * v - volcano * 1.2,
      frost: 0.157,
    }
  }
}

function gulf(shift: number, scale: number): Field {
  return (u, v, coast, hills) => {
    const outline = 1 - oval(u, v, -0.03, 0.12, 0.97, 0.97)
    const bay = oval(u, v, 0.09 - 0.19 * v + shift, -0.47, 0.53, 0.88) - 1
    const fingers = 0.038 * Math.sin(17 * v + 5 * u)
    const cape = Math.min(outline, bay + fingers) + 0.084 * coast
    const islet = 0.17 - oval(u, v, 0.23 + shift, -0.31, 0.72, 0.49)
    const shelf = Math.max(cape, islet)
    const range = 0.066 * mound(u, v, -0.53, 0.07, 0.19, 0.51)
      + 0.045 * mound(u, v, -0.32, 0.54, 0.33, 0.13)
    const hillslope = range * scale * (0.72 + 0.28 * Math.abs(hills))
      * smooth(0.01, 0.24, shelf)
    return {
      height: shelf * 0.105 + hillslope + 0.007 * hills,
      rain: 0.46 + 0.22 * smooth(-0.35, 0.55, u) + 0.18 * mound(u, v, 0.16, 0.4, 0.58, 0.40),
      frost: 0.145,
    }
  }
}

function dryContinent(shift: number, scale: number): Field {
  return (u, v, coast, hills) => {
    const shield = 1 - oval(u, v, -0.03, -0.12, 1.11, 0.99)
    const cape = 1 - oval(u, v, 0.49, 0.47, 0.43, 0.53)
    const coastField = Math.max(shield, cape) + 0.066 * coast
    const plateau = mound(u, v, -0.43 + shift, -0.34, 0.37, 0.46)
      + 0.75 * mound(u, v, 0.59, 0.17, 0.26, 0.43)
    const strata = plateau + 0.15 * hills
    const terraces = 0.03 * smooth(0.24, 0.48, strata) + 0.036 * smooth(0.62, 0.83, strata)
    const land = coastField * 0.107 + terraces * scale * smooth(0.02, 0.27, coastField)
      + 0.006 * hills
    const riverDistance = Math.abs(u - shift - 0.092 * Math.sin(v * 4.3 + 0.5))
    // Keep a downhill grade across the valley floor all the way to its estuary.
    const channel = Math.max(-0.028, (0.765 - v) * 0.046)
      + 0.92 * Math.max(0, riverDistance - 0.052) ** 2
    const valleyFloor = (1 - smooth(0.064, 0.13, riverDistance)) * smooth(-0.88, -0.5, v)
    return {
      height: Math.min(land, channel) + valleyFloor * Math.max(0, channel - land),
      rain: 0.14 + 0.47 * Math.exp(-((riverDistance / 0.12) ** 2)) + 0.07 * (1 - v),
      frost: 0.16,
      sandstone: plateau,
    }
  }
}

function fjords(shift: number, scale: number): Field {
  return (u, v, coast, hills) => {
    const shield = 1 - oval(u, v, -0.34, -0.05, 0.91, 1.18)
    const island = 1 - oval(u, v, 0.49, -0.46, 0.24, 0.28)
    const tongue = 1 - oval(u, v, 0.22, 0.58, 0.47, 0.35)
    const coastField = Math.max(shield, island * 0.57, tongue * 0.64)
    const width = 0.041 + 0.095 * smooth(-0.38, 0.78, u)
    const channels = Math.min(
      Math.abs(v - 0.33 + 0.31 * u - shift),
      Math.abs(v + 0.04 - 0.23 * u),
      Math.abs(v + 0.39 + 0.13 * u + shift),
    )
    const fjord = 0.42 * smooth(-0.57, 0.27, u) * (1 - smooth(width * 0.44, width * 1.54, channels))
    const shelf = coastField - fjord + 0.07 * coast
    const iceField = mound(u, v, -0.53, 0.52, 0.31, 0.49)
      + 0.8 * mound(u, v, -0.57, -0.25, 0.28, 0.39)
    const ice = iceField * 0.098 * scale * (0.79 + 0.21 * Math.abs(hills)) * smooth(0.01, 0.27, shelf)
    return {
      height: shelf * 0.084 + ice + 0.009 * hills,
      rain: 0.51 + 0.14 * smooth(0, 0.7, u) - 0.08 * iceField,
      frost: 0.098 - 0.045 * smooth(0.12, 0.92, iceField),
    }
  }
}

function biomeFor(height: number, rain: number, frost: number, sandstone: number): Biome {
  if (height < -0.024) return 'ocean'
  if (height <= 0) return 'shallow'
  if (height < 0.008) return 'beach'
  if (height > frost) return 'snow'
  if (height > 0.081 || (sandstone > 0.58 && height > 0.05)) return 'rock'
  if (rain < 0.29) return 'desert'
  if (rain > 0.58) return 'forest'
  return 'grass'
}

const profiles = [archipelago, gulf, dryContinent, fjords]

export function proceduralTerrain(seed: string, attempt: number, sampleHeight?: (direction: Direction) => number | undefined) {
  const layout = randomStream(seed, 'landforms', 0)
  const profile = profiles[Math.floor(layout() * profiles.length)]
  const gradedValley = profile === dryContinent
  const angle = layout() * 2 * Math.PI
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  const field = profile((layout() - 0.5) * 0.23, 0.82 + layout() * 0.35)
  const weather = randomStream(seed, 'climate', attempt)
  const rainfall = (weather() - 0.5) * 0.15
  const temperature = (weather() - 0.5) * 0.026
  const relief = createNoise3D(randomStream(seed, 'relief', attempt))
  const rain = createNoise3D(randomStream(seed, 'moisture', attempt))

  return (direction: Direction): Surface => {
    const [x, y, z] = direction
    const landNoise = relief(2.2 * x, 2.2 * y, 2.2 * z)
    const coast = relief(5.9 * x, 5.9 * y, 5.9 * z)
    const hills = relief(14 * x, 14 * y, 14 * z)
    const u = cos * x - sin * y
    const v = sin * x + cos * y
    const front = smooth(-0.20, gradedValley ? 0.42 : 0.54, z)
    const local = gradedValley ? field(u, v, coast, hills)
      : field(u + 0.058 * landNoise, v + 0.045 * coast, coast, hills)
    const global = -0.017 + 0.066 * landNoise + 0.022 * coast + 0.008 * hills
    const height = Math.max(-0.07, Math.min(0.16,
      sampleHeight?.(direction) ?? (global + front * (local.height - global))))
    const moistureNoise = rain(x * 3.6, y * 3.6, z * 3.6)
    const globalRain = 0.49 - 0.20 * Math.abs(y)
    const moisture = Math.max(0, Math.min(1,
      globalRain + front * (local.rain - globalRain) + rainfall + 0.13 * moistureNoise))
    const frost = 0.131 + front * (local.frost - 0.131) + temperature - 0.016 * Math.abs(y)
    const sandstone = (local.sandstone ?? 0) * front
    const biome = biomeFor(height, moisture, frost, sandstone)
    return sandstone > 0.42 && (biome === 'desert' || biome === 'rock')
      ? { height, moisture, biome, geology: 'red-sandstone' }
      : { height, moisture, biome }
  }
}
