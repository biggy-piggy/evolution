import { Matrix4, Object3D, Vector3 } from 'three'
import type { Cell, WorldMap } from '../world/types'
import type { Terrain, Vec3 } from './terrain'

export type CityShape = 'box' | 'roof' | 'cylinder' | 'cone' | 'panel' | 'panel-dark' | 'lamp' | 'halo'
  | 'light-strip' | 'cable' | 'cable-dark' | 'shadow' | 'moored' | 'shelter' | 'hearth' | 'flame'
export interface CityPart {
  readonly matrix: Matrix4
  readonly tint: number
}

export const cityUp = new Vector3(0, 1, 0)
const xAxis = new Vector3(1, 0, 0)

export function tangent(direction: Vector3, out: Vector3) {
  return out.crossVectors(Math.abs(direction.y) > 0.9 ? xAxis : cityUp, direction).normalize()
}

export function radialOffset(direction: Vector3, east: Vector3, north: Vector3, x: number, z: number) {
  return direction.clone().addScaledVector(east, x).addScaledVector(north, z).normalize()
}

export function surfaceAt(sample: Terrain['sample'], direction: Vector3, ...cells: (Cell | undefined)[]) {
  const hint = direction.toArray() as Vec3
  for (const cell of cells) {
    if (!cell) continue
    const surface = sample(hint, cell.id)
    if (surface) return surface
  }
  return undefined
}

export function localSurface(world: WorldMap, sample: Terrain['sample'], direction: Vector3, cell: Cell) {
  return surfaceAt(sample, direction, cell) ?? surfaceAt(sample, direction, ...cell.neighbors.map(id => world.cells[id]))
}

export class CityGeometry {
  readonly parts = new Map<CityShape, CityPart[]>()
  readonly positions: number[] = []
  readonly colors: number[] = []
  electrified = true
  private readonly object = new Object3D()
  private readonly goal = new Vector3()

  place(shape: CityShape, position: Vector3, normal: Vector3, size: Vec3, tint: number, yaw = 0) {
    this.object.position.copy(position)
    this.object.quaternion.setFromUnitVectors(cityUp, normal)
    this.object.rotateY(yaw)
    this.object.scale.set(...size)
    this.store(shape, tint)
  }

  local(shape: CityShape, origin: Object3D, position: Vec3, size: Vec3, tint: number, yaw = 0) {
    this.object.position.set(...position).applyQuaternion(origin.quaternion).add(origin.position)
    this.object.quaternion.copy(origin.quaternion)
    this.object.rotateY(yaw)
    this.object.scale.set(...size)
    this.store(shape, tint)
  }

  beam(a: Vector3, b: Vector3, width: number, thickness: number, tint: number, shape: CityShape = 'box') {
    this.object.position.lerpVectors(a, b, 0.5)
    this.object.up.copy(this.object.position).normalize()
    this.object.lookAt(b)
    this.object.scale.set(width, thickness, a.distanceTo(b) * 1.012)
    this.store(shape, tint)
  }

  strip(a: Vector3, b: Vector3, width: number, tint: number) {
    this.plane(a.clone().lerp(b, 0.5), b, width, a.distanceTo(b) * 1.06, 'light-strip', tint)
  }

  glow(position: Vector3, width: number, tint = 0xff9b32) {
    const east = tangent(position.clone().normalize(), new Vector3())
    this.plane(position, position.clone().add(east), width, width, 'halo', tint)
  }

  shadow(position: Vector3, width: number, depth: number) {
    const east = tangent(position.clone().normalize(), new Vector3())
    this.plane(position, position.clone().add(east), width, depth, 'shadow', 0x312016)
  }

  private plane(position: Vector3, target: Vector3, width: number, length: number,
    shape: 'light-strip' | 'halo' | 'shadow', tint: number) {
    this.object.position.copy(position)
    this.object.up.copy(position).normalize()
    this.object.lookAt(target)
    this.object.rotateX(-Math.PI / 2)
    this.object.scale.set(width, length, 1)
    this.store(shape, tint)
  }

  facade(origin: Object3D, center: Vec3, width: number, height: number, tint: number, yaw: number) {
    this.local('panel', origin, center, [width, height, 1], tint, yaw)
  }

  ribbon(left: Vector3, right: Vector3, nextLeft: Vector3, nextRight: Vector3, color: Vec3) {
    this.triangle(left, right, nextLeft, color)
    this.triangle(nextLeft, right, nextRight, color)
  }

  triangle(a: Vector3, b: Vector3, c: Vector3, color: Vec3) {
    for (const corner of [a, b, c]) {
      this.positions.push(corner.x, corner.y, corner.z)
      this.colors.push(...color)
    }
  }

  orient(origin: Object3D, position: Vector3, forward: Vector3) {
    origin.up.copy(position).normalize()
    origin.position.copy(position)
    origin.lookAt(this.goal.copy(position).add(forward))
  }

  private store(shape: CityShape, tint: number) {
    if (!this.electrified) {
      if (shape === 'lamp' || shape === 'halo' || shape === 'light-strip') return
      if (shape === 'panel') {
        shape = 'panel-dark'
        tint = 0x303d49
      }
      if (shape === 'cable') {
        shape = 'cable-dark'
        tint = 0x736467
      }
    }
    this.object.updateMatrix()
    const part = { matrix: this.object.matrix.clone(), tint }
    const items = this.parts.get(shape)
    if (items) items.push(part)
    else this.parts.set(shape, [part])
  }
}
