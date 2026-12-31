import { icosphere } from './icosphere'
import { proceduralTerrain } from './landforms'
import { generatorFor, rosterFor } from './tribes'
import { fallbackStarts, findStarts, globalStarts } from './spawn'
import { eyraTerrain } from './terrain'
import type { Biome, Cell, Direction, WorldMap } from './types'
import { campVisibility } from './visibility'

const seaLevel = 0
const attemptLimit = 3

export interface GenerationOptions {
  /** Reconstruct the original five settlements of a pre-v3 world. */
  readonly legacy?: boolean
  /** Zero loads the prepared fallback directly. */
  readonly maxAttempts?: number
  /** Overrides elevation on normal attempts for controlled terrain tests. */
  readonly sampleHeight?: (direction: Direction, attempt: number) => number | undefined
}

const forage: Record<Biome, number> = {
  ocean: 0,
  shallow: 0,
  beach: 0.24,
  grass: 0.72,
  forest: 0.81,
  desert: 0.19,
  rock: 0.15,
  snow: 0,
}

function buildCells(seed: string, attempt: number, sampleHeight?: GenerationOptions['sampleHeight']): Cell[] {
  const override = sampleHeight && ((direction: Direction) => sampleHeight(direction, attempt))
  const sample = seed === 'eyra' ? eyraTerrain(attempt, override) : proceduralTerrain(seed, attempt, override)
  const terrain = icosphere.directions.map(sample)
  const downhill = new Int32Array(terrain.length).fill(-1)
  const runoff = new Float64Array(terrain.length)
  const land: number[] = []

  for (const [id, cell] of terrain.entries()) {
    if (cell.height <= seaLevel) continue
    land.push(id)
    runoff[id] = 0.35 + cell.moisture
    let lowest = cell.height
    for (const next of icosphere.neighbors[id]) {
      if (terrain[next].height >= lowest) continue
      downhill[id] = next
      lowest = terrain[next].height
    }
  }

  // Strictly decreasing elevations give a processing order with no cycles,
  // including when a flat or enclosed basin has no lower neighbor.
  land.sort((a, b) => terrain[b].height - terrain[a].height || a - b)
  for (const id of land) {
    const next = downhill[id]
    if (next !== -1) runoff[next] += runoff[id]
  }

  const rivers = Uint8Array.from(runoff, (flow, id) =>
    Number(flow >= 3.8 && terrain[id].height > seaLevel))
  return terrain.map((cell, id) => {
    const neighbors = icosphere.neighbors[id]
    const river = rivers[id] === 1
    const freshWater = cell.height > seaLevel && (river || neighbors.some(next => rivers[next] === 1))
    return {
      ...cell,
      id,
      direction: icosphere.directions[id],
      neighbors,
      downstream: downhill[id] === -1 ? null : downhill[id],
      river,
      freshWater,
      food: forage[cell.biome] * (0.65 + 0.35 * cell.moisture) + (freshWater && forage[cell.biome] > 0 ? 0.12 : 0),
    }
  })
}

export function generateWorld(seed: string, options: GenerationOptions = {}): WorldMap {
  const generatorVersion = options.legacy && seed !== 'eyra' ? 2 : generatorFor(seed)
  const base = { seed, seaLevel, generatorVersion, faces: icosphere.faces }
  const roster = rosterFor(seed, generatorVersion)
  const populate = (cells: Cell[], attempt: number) => {
    const visible = campVisibility(cells, base.faces)
    return generatorVersion < 3 ? findStarts(cells, seed, attempt, visible)
      : globalStarts(cells, seed, roster, attempt, visible)
  }
  const attempts = Math.min(attemptLimit, Math.trunc(options.maxAttempts ?? attemptLimit))
  for (let attempt = 0; attempt < attempts; attempt++) {
    const cells = buildCells(seed, attempt, options.sampleHeight)
    const starts = populate(cells, attempt)
    if (starts !== null) return { ...base, cells, starts, usedFallback: false }
  }

  const cells = buildCells('eyra', 0)
  const starts = generatorVersion < 3 ? fallbackStarts() : populate(cells, attemptLimit)
  if (!starts) throw new Error('Не удалось разместить поселения на запасной карте.')
  return { ...base, cells, starts, usedFallback: true }
}
