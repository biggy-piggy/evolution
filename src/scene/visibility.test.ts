import { BufferAttribute, BufferGeometry, Mesh, MeshBasicMaterial, Raycaster, Vector3 } from 'three'
import { expect, it } from 'vitest'
import { generateWorld } from '../world/generate'
import { buildTerrain } from './terrain'

it.each(['33', '72', '78', '83', '1120', '1700', 'eyra'])(
  'keeps the orbit ray clear of rendered terrain from the opening view or above a remote camp on %s',
  (seed) => {
    const world = generateWorld(seed)
    const terrain = buildTerrain(world)
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new BufferAttribute(terrain.positions, 3))
    geometry.setIndex(new BufferAttribute(terrain.indices, 1))
    const material = new MeshBasicMaterial()
    const mesh = new Mesh(geometry, material)
    const eye = new Vector3(0, 0, 4)

    try {
      expect(world.starts.length).toBeGreaterThanOrEqual(5)
      for (const start of world.starts) {
        const cell = world.cells[start.cellId]
        const target = new Vector3(...cell.direction).multiplyScalar(1 + cell.height)
        if (cell.direction[2] > 0.5) eye.set(0, 0, 4)
        else eye.copy(target).setLength(4)
        const ray = target.clone().sub(eye)
        const cast = new Raycaster(eye, ray.clone().normalize(), 0, ray.length() - 0.00002)
        expect(cast.intersectObject(mesh).length, start.tribeId).toBe(0)
      }
    } finally {
      geometry.dispose()
      material.dispose()
    }
  },
)
