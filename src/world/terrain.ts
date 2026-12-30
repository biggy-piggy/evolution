import { createNoise3D } from 'simplex-noise'
import { randomStream } from './random'
import type { Biome, Cell, Direction } from './types'

type Surface = Pick<Cell, 'height' | 'moisture' | 'biome' | 'geology'>

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function smooth(from: number, to: number, value: number): number {
  const t = clamp((value - from) / (to - from), 0, 1)
  return t * t * (3 - 2 * t)
}

function hill(x: number, y: number, cx: number, cy: number, width: number, depth: number): number {
  return Math.exp(-(((x - cx) / width) ** 2 + ((y - cy) / depth) ** 2))
}

function biomeFor(height: number, moisture: number, latitude: number, sandstone: number): Biome {
  if (height < -0.024) return 'ocean'
  if (height <= 0) return 'shallow'
  if (height < 0.008) return 'beach'
  if (height > 0.151 - 0.067 * smooth(0.52, 0.88, Math.abs(latitude))) return 'snow'
  if (height > 0.082 || (sandstone > 0.48 && moisture < 0.37)) return 'rock'
  if (moisture < 0.25) return 'desert'
  if (moisture > 0.57) return 'forest'
  return 'grass'
}

export function eyraTerrain(attempt: number, sampleHeight?: (direction: Direction) => number | undefined) {
  const seed = 'eyra'
  const noise = createNoise3D(randomStream(seed, 'relief', attempt))
  const rain = createNoise3D(randomStream(seed, 'moisture', attempt))
  const shape = randomStream(seed, 'continents', attempt)
  // Keep the original draw order when rebuilding the authored relief.
  for (let i = 0; i < 5; i++) shape()
  const relief = 0.8 + shape() * 0.42

  return (direction: Direction): Surface => {
    const [x, y, z] = direction
    const broad = noise(2.2 * x, 2.2 * y, 2.2 * z)
    const coast = noise(5.5 * x, 5.5 * y, 5.5 * z)
    const hills = noise(11 * x, 11 * y, 11 * z)
    const detail = noise(27 * x, 27 * y, 27 * z)
    const rainPattern = rain(3 * x, 3 * y, 3 * z)

    // The front-facing channel is shaped in the same XY plane as the opening camera.
    // All coast and climate detail is sampled in XYZ and fades to a global ocean/land field.
    const front = smooth(-0.15, 0.37, z)
    const channel = -0.09 + 0.23 * y + 0.14 * Math.sin(4.8 * y + 0.65)
      + 0.022 * coast + 0.011 * hills
    const width = 0.158 + 0.067 * hill(x, y, 0, -0.58, 1, 0.55)
      - 0.048 * hill(x, y, 0, 0.12, 1, 0.23)
    const bank = Math.abs(x - channel) - width
    const aboveBank = smooth(-0.055, 0.19, bank)
    const waterHeight = -0.042 + 0.029 * hill(x, y, 0, -0.015, 0.33, 0.15)
    const rollingLand = 0.031 + 0.013 * broad + 0.014 * coast + 0.009 * hills + 0.003 * detail
    const shore = waterHeight + smooth(-0.14, 0.095, bank) * (rollingLand - waterHeight)

    const mountainY = 0.846 + 0.035 * Math.sin(8 * x)
    const ridge = hill(x, y, -0.04, mountainY, 0.76, 0.10)
      * (0.092 + 0.024 * (1 - Math.abs(hills)) + 0.021 * coast + 0.017 * detail)
    const northernDivide = 0.064 * smooth(mountainY - 0.12, mountainY + 0.07, y)
    const spires = hill(x, y, -0.76, 0.33, 0.052, 0.086)
      + hill(x, y, -0.60, 0.37, 0.048, 0.080)
    const mesaFootprint = Math.max(
      hill(x, y, 0.38, -0.43, 0.24, 0.115),
      hill(x, y, 0.30, -0.71, 0.25, 0.097),
      hill(x, y, 0.53, -0.59, 0.18, 0.105),
    )
    const mesa = mesaFootprint + 0.12 * hills + 0.05 * detail
    const terrace = 0.022 * smooth(0.20, 0.36, mesa) + 0.038 * smooth(0.52, 0.65, mesa)
    const mesaRelief = terrace * aboveBank

    const global = -0.009 + 0.059 * broad + 0.022 * coast + 0.009 * hills + 0.003 * detail
      + 0.035 * smooth(0.22, 0.70, broad) * (1 - Math.abs(hills))
    const islets = 0.064 * (
      hill(x, y, 0.091, 0.29, 0.042, 0.052) + hill(x, y, -0.286, -0.391, 0.037, 0.048)
    )
    const frontHeight = shore + (ridge + northernDivide) * relief
      + spires * (0.112 + 0.017 * detail) + mesaRelief + islets
    const height = clamp(sampleHeight?.(direction) ?? (global + front * (frontHeight - global)), -0.07, 0.16)

    const east = smooth(0.12, 0.39, x)
    const bayForest = hill(x, y, -0.59, -0.46, 0.35, 0.27)
    const savanna = hill(x, y, -0.51, 0.07, 0.30, 0.27)
    const localRain = 0.55 + 0.22 * east + 0.26 * bayForest - 0.21 * savanna
      - 0.49 * mesaFootprint + 0.13 * rainPattern
    const globalRain = 0.52 + 0.34 * rainPattern - 0.23 * Math.abs(y) + 0.10 * coast
    const moisture = clamp(globalRain + front * (localRain - globalRain), 0, 1)
    const sandstone = mesa * aboveBank * front
    const biome = biomeFor(height, moisture, y, sandstone)

    return (biome === 'rock' || biome === 'desert') && sandstone > 0.37
      ? { height, moisture, biome, geology: 'red-sandstone' }
      : { height, moisture, biome }
  }
}
