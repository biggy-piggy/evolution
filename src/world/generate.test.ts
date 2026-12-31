import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { generateWorld } from './generate'
import { icosphere } from './icosphere'
import type { Cell, WorldMap } from './types'
import { campVisibility } from './visibility'

const tribeOrder = ['aru', 'neya', 'toro', 'kai', 'siv']

function isConnectedByShallows(world: WorldMap): boolean {
  const first = world.starts[0].cellId
  const reached = new Set([first])
  const queue = [first]
  for (const id of queue) {
    for (const next of world.cells[id].neighbors) {
      if (reached.has(next) || world.cells[next].biome === 'ocean') continue
      reached.add(next)
      queue.push(next)
    }
  }
  return world.starts.every(({ cellId }) => reached.has(cellId))
}

function hasViableStarts(world: WorldMap): boolean {
  const camps = world.starts.map(({ cellId }) => world.cells[cellId])
  if (world.generatorVersion >= 3) {
    return camps.length >= 5 && camps.length <= 15
      && new Set(world.starts.map(start => start.tribeId)).size === camps.length
      && new Set(camps).size === camps.length
      && camps.some(camp => camp.direction[2] < 0)
      && camps.every(camp => camp.height > world.seaLevel && camp.height <= 0.076
        && camp.freshWater && camp.food > 0 && camp.neighbors.some(id => world.cells[id].height > camp.height))
  }
  return world.starts.map(({ tribeId }) => tribeId).join() === tribeOrder.join()
    && new Set(camps).size === 5
    && camps.every((camp, index) => {
      const [x, y, z] = camp.direction
      return camp.height > world.seaLevel && camp.height <= 0.076
        && z >= 0.62 && camp.freshWater && camp.food > 0
        && camp.neighbors.some(id => world.cells[id].height > camp.height)
        && camps.slice(0, index).every(({ direction: [otherX, otherY] }) =>
          Math.hypot(x - otherX, y - otherY) >= 0.33)
    })
    && isConnectedByShallows(world)
}

function frontLandComponents(world: WorldMap): number[] {
  const land = new Set(world.cells.filter(cell => cell.height > 0 && cell.direction[2] >= 0.26)
    .map(cell => cell.id))
  const sizes: number[] = []
  for (const id of land) {
    land.delete(id)
    const component = [id]
    for (const current of component) {
      for (const next of world.cells[current].neighbors) {
        if (land.delete(next)) component.push(next)
      }
    }
    sizes.push(component.length)
  }
  return sizes.sort((a, b) => b - a)
}

describe('generateWorld', () => {
  it('preserves the complete authored Eyra world', () => {
    const world = generateWorld('eyra')
    const snapshot = JSON.stringify(world, (_key, value: unknown) =>
      typeof value === 'number' && !Number.isInteger(value) ? Number(value.toFixed(10)) : value)
    expect(createHash('sha256').update(snapshot).digest('hex'))
      .toBe('de7a1d66befe6bbd56dd469b60c22586f74f83dc6e0368a4a87ac61061de1ae4')
  })

  it('separates islands, a gulf, an arid continent and a frozen coast in the opening view', () => {
    const archipelago = generateWorld('4')
    const gulf = generateWorld('siv')
    const continent = generateWorld('21')
    const glacier = generateWorld('20')
    for (const world of [archipelago, gulf, continent, glacier]) {
      expect(world.usedFallback, world.seed).toBe(false)
      expect(hasViableStarts(world), world.seed).toBe(true)
    }
    expect(frontLandComponents(archipelago).filter(size => size > 35).length).toBeGreaterThanOrEqual(3)
    const continentalPatches = frontLandComponents(continent)
    expect(continentalPatches[0]).toBeGreaterThan(0.9 * continentalPatches.reduce((a, b) => a + b, 0))
    expect(continent.cells.filter(cell => cell.direction[2] > 0.45 && cell.biome === 'desert').length)
      .toBeGreaterThan(450)
    const riverReachesSea = continent.cells.some(cell => {
      if (!cell.river || cell.direction[2] < 0.55) return false
      let end = cell
      let length = 0
      while (end.downstream !== null) {
        end = continent.cells[end.downstream]
        length++
      }
      return end.height <= 0 && length >= 25
    })
    expect(riverReachesSea).toBe(true)
    expect(glacier.cells.filter(cell => cell.direction[2] > 0.45 && cell.biome === 'snow').length)
      .toBeGreaterThan(240)

    // Weight by projected area so tiny coast changes near the limb cannot pass as a new silhouette.
    const worlds = [generateWorld('eyra'), archipelago, gulf, continent, glacier]
    for (const [index, a] of worlds.entries()) {
      for (const b of worlds.slice(index + 1)) {
        let changedArea = 0
        let viewArea = 0
        for (const cell of a.cells) {
          const z = cell.direction[2]
          if (z <= 0.28) continue
          viewArea += z
          if ((cell.height > 0) !== (b.cells[cell.id].height > 0)) changedArea += z
        }
        expect(changedArea / viewArea, `${a.seed} vs ${b.seed}`).toBeGreaterThan(0.20)
      }
    }
  })

  it('replays the entire world and varies the coastline and biomes with the seed', () => {
    const eyra = generateWorld('eyra')
    const siv = generateWorld('siv')
    expect(eyra.generatorVersion).toBeGreaterThan(0)
    expect(generateWorld('eyra')).toEqual(eyra)
    expect(siv.faces).toEqual(eyra.faces)
    expect(siv.cells.map(cell => cell.direction)).toEqual(eyra.cells.map(cell => cell.direction))
    expect(siv.cells.filter((cell, id) => (cell.height > 0) !== (eyra.cells[id].height > 0)).length)
      .toBeGreaterThan(300)
    expect(siv.cells.filter((cell, id) => cell.direction[2] > 0.37 && cell.biome !== eyra.cells[id].biome).length)
      .toBeGreaterThan(150)
    for (const seed of ['', '  ', 'Эйра 🌍']) {
      const world = generateWorld(seed)
      expect(world.seed).toBe(seed)
      expect(generateWorld(seed)).toEqual(world)
    }
  })

  it('builds a closed icosphere with reciprocal neighbors and outward-wound faces', () => {
    const world = generateWorld('eyra')
    expect(world.seaLevel).toBe(0)
    expect(world.cells).toHaveLength(10_242)
    expect(world.faces).toHaveLength(20_480)
    const edges = new Map<number, number>()
    for (const [a, b, c] of world.faces) {
      const [ax, ay, az] = world.cells[a].direction
      const [bx, by, bz] = world.cells[b].direction
      const [cx, cy, cz] = world.cells[c].direction
      const orientation = ax * (by * cz - bz * cy)
        + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)
      if (orientation <= 0) throw new Error(`Invalid orientation for face ${a},${b},${c}`)
      for (const [u, v] of [[a, b], [b, c], [c, a]]) {
        const key = Math.min(u, v) * world.cells.length + Math.max(u, v)
        edges.set(key, (edges.get(key) ?? 0) + 1)
      }
    }
    expect([...edges.values()].every(count => count === 2)).toBe(true)
    expect(world.cells.filter(cell => cell.neighbors.length === 5)).toHaveLength(12)
    for (const [id, cell] of world.cells.entries()) {
      const unique = new Set(cell.neighbors)
      if (cell.id !== id || Math.abs(Math.hypot(...cell.direction) - 1) > 1e-12
        || unique.size !== cell.neighbors.length || unique.size < 5 || unique.size > 6) {
        throw new Error(`Invalid cell ${id}`)
      }
      for (const neighbor of unique) {
        const key = Math.min(id, neighbor) * world.cells.length + Math.max(id, neighbor)
        if (!edges.has(key) || !world.cells[neighbor].neighbors.includes(id)) {
          throw new Error(`Invalid adjacency ${id} → ${neighbor}`)
        }
      }
    }
  })

  it('routes rivers and runoff strictly downhill to the sea or an inland sink', () => {
    const { cells } = generateWorld('eyra')
    expect(cells.filter(cell => cell.river && cell.downstream !== null).length).toBeGreaterThan(20)
    let mouths = 0
    for (const cell of cells) {
      if (cell.river && (!cell.freshWater || cell.height <= 0)) throw new Error(`Invalid river ${cell.id}`)
      if (cell.downstream === null) {
        if (cell.height > 0 && cell.neighbors.some(id => cells[id].height < cell.height)) {
          throw new Error(`Runoff stops uphill at ${cell.id}`)
        }
        continue
      }
      const next = cells[cell.downstream]
      if (cell.height <= 0 || !cell.neighbors.includes(next.id) || next.height >= cell.height) {
        throw new Error(`Invalid flow ${cell.id} → ${next.id}`)
      }
      if (cell.river && next.height > 0 && !next.river) throw new Error(`Broken river at ${cell.id}`)
      if (cell.river && next.height <= 0) mouths++
    }
    expect(mouths).toBeGreaterThan(0)
  })

  it('preserves the reference composition of Eyra from +Z', () => {
    const world = generateWorld('eyra')
    const sample = (x: number, y: number): Cell => world.cells.reduce((best, cell) => {
      const distance = ({ direction: [cx, cy] }: Cell) => Math.hypot(cx - x, cy - y)
      return cell.direction[2] > 0 && (best.direction[2] <= 0 || distance(cell) < distance(best))
        ? cell : best
    })
    expect(world.usedFallback).toBe(false)
    expect(sample(-0.5, 0.05).biome).toBe('grass')
    expect(sample(0.44, 0.03).biome).toBe('forest')
    expect(sample(-0.59, -0.43).biome).toBe('forest')
    expect(sample(0, 0).biome).toBe('shallow')
    for (let x = -0.24; x <= 0.24; x += 0.025) {
      expect(sample(x, 0).biome).not.toBe('ocean')
    }
    expect(sample(-0.22, -0.39).height).toBeLessThan(0)
    expect(sample(0.08, 0.5).height).toBeLessThan(0)
    expect(world.cells.filter(cell => cell.direction[2] > 0 && cell.direction[1] > 0.72
      && cell.biome === 'snow').length).toBeGreaterThan(40)
    expect(world.cells.filter(cell => cell.direction[2] > 0 && cell.direction[0] > 0
      && cell.direction[1] < -0.35 && cell.geology === 'red-sandstone').length).toBeGreaterThan(70)
    expect(sample(-0.76, 0.33).height).toBeGreaterThan(0.085)
    expect(sample(-0.60, 0.37).height).toBeGreaterThan(0.085)
    const [[aruX], [neyaX], [toroX, toroY], [kaiX, kaiY], [sivX, sivY]] =
      world.starts.map(({ cellId }) => world.cells[cellId].direction)
    expect(aruX).toBeLessThan(-0.34)
    expect(neyaX).toBeGreaterThan(0.34)
    expect(toroX).toBeGreaterThan(0.09)
    expect(toroY).toBeLessThan(-0.35)
    expect(kaiX).toBeGreaterThan(0.12)
    expect(kaiY).toBeGreaterThan(0.34)
    expect(sivX).toBeLessThan(-0.45)
    expect(sivY).toBeLessThan(-0.28)
    expect(hasViableStarts(world)).toBe(true)
  })

  it('finds supplied camps across both hemispheres on 100 seeds', () => {
    let fallbacks = 0
    const topologies = new Set<string>()
    const biomePatterns = new Set<string>()
    for (let n = 0; n < 100; n++) {
      const world = generateWorld(String(n))
      expect(hasViableStarts(world), `seed ${n}`).toBe(true)
      expect(world.cells.every(cell => cell.height >= -0.07 && cell.height <= 0.16
        && cell.moisture >= 0 && cell.moisture <= 1 && cell.food >= 0)).toBe(true)
      if (world.usedFallback) fallbacks++
      topologies.add(world.cells.map(cell => cell.height > 0 ? '1' : '0').join(''))
      biomePatterns.add(world.cells.map(cell => cell.biome).join(','))
    }
    console.info(`World sample (seeds 0–99): ${fallbacks} fallbacks, ${topologies.size} coastlines, ${biomePatterns.size} biome maps`)
    expect(fallbacks).toBe(0)
    expect(topologies.size).toBe(100)
    expect(biomePatterns.size).toBe(100)
  }, 15_000)

  it('rejects a camp in front of the sphere when a mountain blocks the ray to its ground', () => {
    const target = [0.71, 0.12, Math.sqrt(1 - 0.71 ** 2 - 0.12 ** 2)] as const
    const camp = icosphere.directions.reduce((best, direction, id, directions) =>
      Math.hypot(...direction.map((value, i) => value - target[i]))
        < Math.hypot(...directions[best].map((value, i) => value - target[i])) ? id : best, 0)
    const flat = icosphere.directions.map(direction => ({ direction, height: 0.018 }))
    const [x, y, z] = flat[camp].direction
    const alongRay = [0.94 * 1.018 * x, 0.94 * 1.018 * y, 0.94 * 1.018 * z + 0.06 * 3.75]
    const peak = alongRay.map(value => value / Math.hypot(...alongRay))
    const terrainWithPeak = (scale: number) => flat.map((cell, id) => {
      if (id === camp) return cell
      const distance = Math.hypot(...cell.direction.map((value, i) => value - peak[i]))
      return { ...cell, height: cell.height + scale * Math.exp(-((distance / 0.055) ** 2)) }
    })
    expect(z).toBeGreaterThan(0.62)
    expect(campVisibility(flat, icosphere.faces)(camp)).toBe(true)
    expect(campVisibility(terrainWithPeak(0.142), icosphere.faces, 0)(camp)).toBe(false)
    const nearMiss = terrainWithPeak(0.11)
    expect(campVisibility(nearMiss, icosphere.faces, 0)(camp)).toBe(true)
    expect(campVisibility(nearMiss, icosphere.faces)(camp)).toBe(false)
  })

  it.each(['eyra', '1120', '1700'])('keeps every opening ray clear in world %s', seed => {
    const world = generateWorld(seed)
    const visible = campVisibility(world.cells, world.faces)
    expect(world.usedFallback).toBe(false)
    const opening = world.starts.filter(({ cellId }) => world.cells[cellId].direction[2] > 0.5)
    expect(opening.length).toBeGreaterThanOrEqual(2)
    expect(opening.filter(({ cellId }) => !visible(cellId))).toEqual([])
  })

  it('uses the second attempt when the first terrain cannot support camps', () => {
    const seen = new Set<number>()
    const sampleHeight = (_direction: Cell['direction'], attempt: number) => {
      seen.add(attempt)
      return attempt === 0 ? -0.05 : undefined
    }
    expect(generateWorld('311', { maxAttempts: 1, sampleHeight }).usedFallback).toBe(true)
    seen.clear()
    const second = generateWorld('311', { sampleHeight })
    expect([...seen]).toEqual([0, 1])
    expect(second.usedFallback).toBe(false)
    expect(hasViableStarts(second)).toBe(true)
    expect(generateWorld('311', { maxAttempts: 2, sampleHeight })).toEqual(second)
  })

  it('caps retries on flat terrain and replays the prepared fallback', () => {
    const prepared = generateWorld('forced', { maxAttempts: 0 })
    expect(prepared.seed).toBe('forced')
    expect(prepared.usedFallback).toBe(true)
    expect(hasViableStarts(prepared)).toBe(true)
    for (const height of [-0.05, 0.028]) {
      let samples = 0
      const world = generateWorld('forced', {
        maxAttempts: 20,
        sampleHeight: () => {
          samples++
          return height
        },
      })
      expect(samples).toBe(3 * prepared.cells.length)
      expect(world).toEqual(prepared)
    }
  })
})
