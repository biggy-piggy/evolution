import { BufferGeometry, Float32BufferAttribute, Vector3 } from 'three'
import { expect, it } from 'vitest'
import { buildTerrainOcclusion } from './terrainOcclusion'

it('indexes multiple blocks and stops at the projected point', () => {
  const mesh = new BufferGeometry()
  const positions: number[] = []
  const indices: number[] = []

  for (let triangle = 0; triangle < 130; triangle++) {
    const x = triangle - 65
    positions.push(x - 0.4, -0.5, 0, x + 0.4, -0.5, 0, x, 0.5, 0)
    indices.push(triangle * 3, triangle * 3 + 1, triangle * 3 + 2)
  }
  mesh.setAttribute('position', new Float32BufferAttribute(positions, 3))
  mesh.setIndex(indices)
  const blocked = buildTerrainOcclusion(mesh)!

  for (const x of [-65, -33, 0, 62, 64]) {
    expect(blocked(new Vector3(x, 0, 1), new Vector3(x, 0, -1))).toBe(true)
  }
  expect(blocked(new Vector3(0, 0, 2), new Vector3(0, 0, 1))).toBe(false)
  expect(blocked(new Vector3(0, 0, 2), new Vector3(0, 0, 0))).toBe(false)
  expect(blocked(new Vector3(0.5, 0, 1), new Vector3(0.5, 0, -1))).toBe(false)
  expect(blocked(new Vector3(50, 0, 1), new Vector3(60, 0, 1))).toBe(false)
})

it('tests a non-indexed face from both sides', () => {
  const mesh = new BufferGeometry()
  mesh.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 0, 1, 0], 3))
  const blocked = buildTerrainOcclusion(mesh)!

  expect(blocked(new Vector3(0, 0, -1), new Vector3(0, 0, 1))).toBe(true)
  expect(buildTerrainOcclusion(new BufferGeometry())).toBeNull()
})
