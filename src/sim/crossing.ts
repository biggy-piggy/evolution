import { generateWorld } from '../world/generate'
import type { Cell, TribeId } from '../world/types'
import { initializeGame, newGame } from './engine'
import type { SimState } from './engine'
import { route } from './route'
import type { SettlementOptions } from './settlements'

export const crossingBanks = [4970, 2195] as const

// A narrow section across the far northern ridge. The western and eastern shores,
// the foreground saddle and the entire southern coast keep their original elevations.
const northernCut = new Set([
  54, 217, 241, 800, 847, 932, 3142, 3157, 3160, 3168, 3313, 3340, 3342, 3344,
  3347, 3358, 3360, 3361, 3673, 3688, 3690, 3691,
])
const cutElevation = -0.023
const saddleElevation = -0.01995
const saddleCells = new Set([25, 337, 1256, 1305, 4966, 5146, 5150])
const startTick = 7200
const lowTick = 7500
const riseTick = 10041
const floodTick = 10200
const endTick = 10800
const lowWater = -0.020

function channelCell(cell: Cell, height: number): Cell {
  return {
    ...cell, height, biome: 'shallow', food: 0, freshWater: false, river: false, downstream: null,
  }
}

export function eyra(stock: number): SimState {
  const original = generateWorld('eyra')
  const cells = original.cells.map(cell => {
    if (northernCut.has(cell.id)) return channelCell(cell, cutElevation)
    if (saddleCells.has(cell.id)) return channelCell(cell, saddleElevation)
    return cell
  })
  const map = { ...original, cells }
  const [west, east] = crossingBanks
  const causeway = route({ ...map, seaLevel: lowWater }, west, east, false)
  if (!causeway) throw new Error('Не удалось подготовить перешеек Эйры.')

  const settlements: Partial<Record<TribeId, SettlementOptions>> = {
    aru: { food: 12, yieldFactor: 0.12, stone: 1 },
    neya: { food: stock, yieldFactor: 1.2, port: east },
    toro: { yieldFactor: 0.85 },
    kai: { yieldFactor: 0.95 },
    siv: { yieldFactor: 1.1 },
  }
  return initializeGame(map, {
    tick: startTick, endTick, settlements,
    climate: {
      water: [[startTick, map.seaLevel], [lowTick, lowWater], [riseTick, lowWater], [floodTick, map.seaLevel]],
      shoreline: { cellId: west, sill: Math.min(...causeway.map(id => map.cells[id].height)) },
    },
  })
}

export function createGame({ seed, stock }: { seed: string; stock: 80 | 10 | null }): SimState {
  return stock === null ? newGame(seed) : eyra(stock)
}
