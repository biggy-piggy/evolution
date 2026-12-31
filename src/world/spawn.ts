import { randomStream } from './random'
import type { CampStart, Cell, TribeId } from './types'

const sites = {
  aru: [-0.50, 0.06, 'grass'],
  neya: [0.50, -0.045, 'forest'],
  toro: [0.19, -0.51, 'grass'],
  kai: [0.27, 0.47, 'forest'],
  siv: [-0.59, -0.41, 'forest'],
} as const
const tribeOrder = Object.keys(sites) as (keyof typeof sites)[]
// V1 camp indices on the prepared Eyra terrain at attempt zero.
const fallbackCells = { aru: 5086, neya: 8724, toro: 6723, kai: 4629, siv: 9111 } as const

function coastalRegions(cells: readonly Cell[]): Int32Array {
  // Shallow crossing permits future coastal travel and the routes exposed at low sea level.
  const regions = new Int32Array(cells.length).fill(-1)
  for (const cell of cells) {
    if (cell.biome === 'ocean' || regions[cell.id] !== -1) continue
    regions[cell.id] = cell.id
    const queue = [cell.id]
    for (const id of queue) {
      for (const next of cells[id].neighbors) {
        if (regions[next] !== -1 || cells[next].biome === 'ocean') continue
        regions[next] = cell.id
        queue.push(next)
      }
    }
  }
  return regions
}

function isHabitable(cell: Cell, cells: readonly Cell[]): boolean {
  if (cell.height <= 0.008 || cell.height > 0.076
    || !cell.freshWater || cell.food <= 0) return false

  let low = cell.height
  let high = cell.height
  for (const id of cell.neighbors) {
    low = Math.min(low, cells[id].height)
    high = Math.max(high, cells[id].height)
  }
  return high > cell.height && high - low <= 0.038
}

export function findStarts(
  cells: readonly Cell[], seed: string, attempt: number, visible: (id: number) => boolean,
): CampStart[] | null {
  const habitable = cells.filter(cell => cell.direction[2] >= 0.62 && isHabitable(cell, cells))
  if (habitable.length < tribeOrder.length) return null
  const random = randomStream(seed, 'camps', attempt)
  const regions = coastalRegions(cells)
  if (seed !== 'eyra') return spreadStarts(habitable, regions, random, visible)

  const candidates = tribeOrder.map(tribeId => {
    const [targetX, targetY, preferred] = sites[tribeId]
    return habitable.flatMap(cell => {
      const distance = Math.hypot(cell.direction[0] - targetX, cell.direction[1] - targetY)
      if (distance > 0.151) return []
      const biomePenalty = cell.biome !== preferred ? 0.035 : 0
      return [{ cell, score: distance + biomePenalty + 0.021 * random() }]
    }).sort((a, b) => a.score - b.score)
  })
  if (candidates.some(choices => choices.length === 0)) return null

  // Try the closest sites first, but reserve enough candidates in each region
  // to let a later camp resolve a spacing conflict.
  for (const { cell } of candidates[0]) {
    if (!visible(cell.id)) continue
    const region = regions[cell.id]
    const slots = candidates.slice(1).map(choices =>
      choices.filter(choice => regions[choice.cell.id] === region).slice(0, 16))
    if (slots.some(slot => slot.length === 0)) continue
    const chosen = [cell]
    function place(slot: number): boolean {
      if (slot === slots.length) return true
      for (const { cell: next } of slots[slot]) {
        const [x, y] = next.direction
        if (chosen.some(({ direction: [cx, cy] }) => Math.hypot(x - cx, y - cy) < 0.33)) continue
        if (!visible(next.id)) continue
        chosen.push(next)
        if (place(slot + 1)) return true
        chosen.pop()
      }
      return false
    }
    if (place(0)) return tribeOrder.map((tribeId, index) => ({ tribeId, cellId: chosen[index].id }))
  }
  return null
}

function spreadStarts(
  habitable: readonly Cell[], regions: Int32Array, random: () => number, visible: (id: number) => boolean,
): CampStart[] | null {
  const byRegion = new Map<number, { cell: Cell; priority: number }[]>()
  for (const cell of habitable) {
    const region = regions[cell.id]
    const group = byRegion.get(region) ?? []
    group.push({ cell, priority: random() * 0.13 + cell.direction[2] * 0.16 })
    byRegion.set(region, group)
  }

  const groups = [...byRegion.values()].filter(group => group.length >= tribeOrder.length)
    .sort((a, b) => b.length - a.length)
  for (const group of groups) {
    const viable = group.sort((a, b) => b.priority - a.priority)
    let originsTried = 0
    for (const { cell: first } of viable) {
      if (!visible(first.id)) continue
      if (originsTried++ === 12) break
      const chosen = [first]
      while (chosen.length < tribeOrder.length) {
        const ranked = viable.flatMap(({ cell, priority }) => {
          const [x, y] = cell.direction
          const spacing = Math.min(...chosen.map(({ direction: [cx, cy] }) => Math.hypot(x - cx, y - cy)))
          return spacing >= 0.33 ? [{ cell, score: spacing + priority }] : []
        }).sort((a, b) => b.score - a.score)
        const next = ranked.find(({ cell }) => visible(cell.id))
        if (!next) break
        chosen.push(next.cell)
      }
      if (chosen.length === tribeOrder.length) {
        return tribeOrder.map((tribeId, index) => ({ tribeId, cellId: chosen[index].id }))
      }
    }
  }
  return null
}

export function fallbackStarts(): CampStart[] {
  return tribeOrder.map(tribeId => ({ tribeId, cellId: fallbackCells[tribeId] }))
}

// Spread across the globe in 3D. A pair within travelling distance leaves
// room for early contacts even when the remaining peoples are far apart.
export function globalStarts(
  cells: readonly Cell[], seed: string, roster: readonly TribeId[], attempt: number, visible: (id: number) => boolean,
): CampStart[] | null {
  const random = randomStream(seed, 'settlement', attempt)
  const regions = coastalRegions(cells)
  const candidates = cells.filter(c => isHabitable(c, cells)).map(cell => ({
    cell,
    distance: Infinity,
    quality: 0.26 * random() + 0.15 * cell.food + 0.03 * Number(cell.river),
  }))
  const chosen: Cell[] = []
  const occupied = new Set<number>()
  const biomes = new Set<string>()
  const rear = Math.floor(roster.length / 4)
  for (let i = 0; i < roster.length; i++) {
    let best: Cell | undefined
    let bestScore = -Infinity
    for (const { cell, distance, quality } of candidates) {
      if (distance < 0.32) continue
      const z = cell.direction[2]
      if (i < 2 && z <= 0.5) continue
      if (i >= 2 && i < rear + 2 && z >= -0.15) continue
      let score = quality
      if (i === 0) score += z * 0.24
      else if (i === 1) score += (occupied.has(regions[cell.id]) ? 0.45 : 0) - Math.abs(distance - 0.58)
      else score += distance + (occupied.has(regions[cell.id]) ? 0 : 0.12) + (biomes.has(cell.biome) ? 0 : 0.12)
      if (score <= bestScore || (z > 0.5 && !visible(cell.id))) continue
      best = cell
      bestScore = score
    }
    if (!best) return null
    chosen.push(best)
    occupied.add(regions[best.id])
    biomes.add(best.biome)
    const [x, y, z] = best.direction
    for (const site of candidates) {
      const [u, v, w] = site.cell.direction
      site.distance = Math.min(site.distance, Math.hypot(u - x, v - y, w - z))
    }
  }
  return roster.map((tribeId, i) => ({ tribeId, cellId: chosen[i].id }))
}
