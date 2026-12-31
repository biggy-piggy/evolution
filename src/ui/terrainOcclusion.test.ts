import { BufferGeometry, Float32BufferAttribute, InterleavedBuffer, InterleavedBufferAttribute, Vector3 } from 'three'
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

it('reuses unchanged geometry and invalidates on either attribute replacement or version update', () => {
  const vertices = [-1, -1, 0, 1, -1, 0, 0, 1, 0, 4, -1, 0, 6, -1, 0, 5, 1, 0]
  const mesh = new BufferGeometry()
    .setAttribute('position', new Float32BufferAttribute(vertices, 3))
    .setIndex([0, 1, 2])
  const origin = new Vector3(0, 0, 1), target = new Vector3(0, 0, -1)
  const initial = buildTerrainOcclusion(mesh)!
  expect(buildTerrainOcclusion(mesh)).toBe(initial)
  expect(initial(origin, target)).toBe(true)

  const positions = new Float32BufferAttribute(vertices.map((coordinate, i) => i % 3 === 0 ? coordinate + 5 : coordinate), 3)
  mesh.setAttribute('position', positions)
  const replacedPositions = buildTerrainOcclusion(mesh)!
  expect(replacedPositions).not.toBe(initial)
  expect(replacedPositions(origin, target)).toBe(false)

  positions.set(vertices)
  positions.needsUpdate = true
  const updatedPositions = buildTerrainOcclusion(mesh)!
  expect(updatedPositions).not.toBe(replacedPositions)
  expect(updatedPositions(origin, target)).toBe(true)

  mesh.setIndex([3, 4, 5])
  const replacedIndex = buildTerrainOcclusion(mesh)!
  expect(replacedIndex).not.toBe(updatedPositions)
  expect(replacedIndex(origin, target)).toBe(false)

  const index = mesh.getIndex()!
  index.set([0, 1, 2])
  index.needsUpdate = true
  const updatedIndex = buildTerrainOcclusion(mesh)!
  expect(updatedIndex).not.toBe(replacedIndex)
  expect(updatedIndex(origin, target)).toBe(true)
  expect(buildTerrainOcclusion(mesh)).toBe(updatedIndex)
})

it('tracks the backing buffer version for interleaved positions', () => {
  const data = new InterleavedBuffer(new Float32Array([-1, -1, 0, 0, 1, -1, 0, 0, 0, 1, 0, 0]), 4)
  const positions = new InterleavedBufferAttribute(data, 3, 0)
  const mesh = new BufferGeometry().setAttribute('position', positions)
  const initial = buildTerrainOcclusion(mesh)!
  positions.setX(0, 4).setX(1, 6).setX(2, 5)
  data.needsUpdate = true

  const updated = buildTerrainOcclusion(mesh)!
  expect(updated).not.toBe(initial)
  expect(updated(new Vector3(5, 0, 1), new Vector3(5, 0, -1))).toBe(true)
})
