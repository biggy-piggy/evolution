import { describe, expect, it } from 'vitest'
import { add, buildTerrain, cross, dot, randomFor, scale, subtract, unit } from './terrain'
import type { TerrainMap, Vec3 } from './terrain'

const mapside: TerrainMap = {
  seed: 'eyra',
  seaLevel: 0,
  starts: [],
  cells: [
    { id: 11, direction: unit([-0.16, -0.15, 1]), height: -0.037, moisture: 0.9, biome: 'ocean' },
    { id: 25, direction: unit([0.16, -0.15, 1]), height: -0.025, moisture: 0.8, biome: 'shallow' },
    { id: 33, direction: unit([0.16, 0.15, 1]), height: 0.121, moisture: 0.7, biome: 'forest' },
    { id: 60, direction: unit([-0.16, 0.15, 1]), height: 0.16, moisture: 0.3, biome: 'snow' },
    { id: 81, direction: unit([0.01, 0.36, 1]), height: 0.13, moisture: 0.4, biome: 'rock' },
  ],
  faces: [[11, 25, 33], [11, 33, 60], [60, 33, 81]],
}

const triple = (array: Float32Array, index: number): Vec3 => [array[index * 3], array[index * 3 + 1], array[index * 3 + 2]]

describe('terrain prepared for orbit', () => {
  it('welds shared edges, preserves outward winding and omits inland ocean triangles', () => {
    const mesh = buildTerrain(mapside)
    const points = Array.from({ length: mesh.positions.length / 3 }, (_, i) => triple(mesh.positions, i).join(','))
    expect(new Set(points).size).toBe(points.length)
    expect(mesh.waterIndices.length).toBeGreaterThan(0)
    expect(mesh.waterIndices.length).toBeLessThan(mesh.indices.length)
    for (let i = 0; i < mesh.indices.length; i += 3) {
      const [a, b, c] = Array.from(mesh.indices.subarray(i, i + 3), index => triple(mesh.positions, index))
      expect(dot(cross(subtract(b, a), subtract(c, a)), a)).toBeGreaterThan(0)
    }
    for (let i = 0; i < mesh.waterIndices.length; i += 3) {
      const depth = Array.from(mesh.waterIndices.subarray(i, i + 3), index => mesh.waterDepth[index])
      expect(Math.max(...depth)).toBeGreaterThanOrEqual(0)
    }
  })

  it('preserves world heights at cell centers and samples the actual rendered slope', () => {
    const mesh = buildTerrain(mapside)
    for (const cell of mapside.cells) {
      expect(mesh.sample(cell.direction, cell.id)?.height).toBeCloseTo(cell.height, 6)
    }
    const a = mapside.cells[0].direction
    const c = mapside.cells[2].direction
    const seam = unit(add(scale(a, 0.57), scale(c, 0.43)))
    const surface = mesh.sample(seam, 25)
    expect(surface?.height).toBeCloseTo(mesh.sample(seam, 60)?.height ?? NaN, 7)
    expect(surface?.height).toBeGreaterThan(-0.037)
    expect(surface?.height).toBeLessThan(0.121)
    expect(mesh.sample(unit([0, 0, -1]), 11)).toBeUndefined()
  })

  it('repeats the authored noise for a seed without changing the map or sea radius', () => {
    const terrain = buildTerrain(mapside)
    expect(buildTerrain(mapside).colors).toEqual(terrain.colors)
    expect(buildTerrain({ ...mapside, seed: 'siv' }).colors).not.toEqual(terrain.colors)
    expect(mapside.cells[0].height).toBe(-0.037)
    for (let i = 0; i < terrain.waterPositions.length / 3; i++) {
      expect(Math.hypot(...triple(terrain.waterPositions, i))).toBeCloseTo(1, 6)
    }
    const rolls = randomFor('aru')
    expect(Array.from({ length: 10 }, rolls)).toEqual(Array.from({ length: 10 }, randomFor('aru')))
  })

  it('keeps red sandstone warm at the same elevation as the snowy crest', () => {
    const cells = mapside.cells.map(cell => ({ ...cell, geology: 'red-sandstone' as const }))
    const red = buildTerrain({ ...mapside, cells })
    const cold = buildTerrain(mapside)
    const peak = cells[3].direction
    const index = Array.from({ length: cold.positions.length / 3 }, (_, i) => i)
      .find(i => dot(unit(triple(cold.positions, i)), peak) > 0.999999999)
    expect(index).toBeDefined()
    const [r, , b] = triple(red.colors, index!)
    const [coldR, , coldB] = triple(cold.colors, index!)
    expect(r / b).toBeGreaterThan(coldR / coldB)
    expect(r / b).toBeGreaterThan(2.5)
  })

  it('accepts an empty surface', () => {
    const terrain = buildTerrain({ ...mapside, cells: [], faces: [] })
    expect(terrain.positions.length).toBe(0)
    expect(terrain.waterIndices.length).toBe(0)
    expect(terrain.sample([0, 0, 1], 11)).toBeUndefined()
  })
})
