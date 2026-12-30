import { BoxGeometry, CylinderGeometry, IcosahedronGeometry, type BufferGeometry } from 'three'
import { rgb, type Vec3 } from './terrain'
import type { Model } from './models'

class CityModel {
  private positions: number[] = []
  private colors: number[] = []

  box(center: Vec3, size: Vec3, tint: number) {
    this.add(new BoxGeometry(), center, size, tint)
    return this
  }

  stone(center: Vec3, size: Vec3, tint: number) {
    this.add(new IcosahedronGeometry(0.5), center, size, tint)
    return this
  }

  cylinder(center: Vec3, size: Vec3, tint: number, top = 0.5) {
    this.add(new CylinderGeometry(top, 0.5, 1, 8), center, size, tint)
    return this
  }

  finish(): Model {
    return { position: new Float32Array(this.positions), color: new Float32Array(this.colors) }
  }

  private add(geometry: BufferGeometry, center: Vec3, size: Vec3, tint: number) {
    const flat = geometry.index ? geometry.toNonIndexed() : geometry
    const positions = flat.getAttribute('position')
    const color = rgb(tint)
    for (let i = 0; i < positions.count; i++) {
      this.positions.push(center[0] + positions.getX(i) * size[0], center[1] + positions.getY(i) * size[1],
        center[2] + positions.getZ(i) * size[2])
      this.colors.push(...color)
    }
    flat.dispose()
    if (flat !== geometry) geometry.dispose()
  }
}

export const grazingCattle = (() => {
  const shape = new CityModel()
    .stone([0, 0.58, -0.035], [0.61, 0.59, 1.07], 0xdfbb8b)
    .stone([0, 0.57, 0.46], [0.40, 0.41, 0.42], 0x9d713f)
    .stone([0, 0.515, 0.62], [0.34, 0.19, 0.22], 0xa78461)
    .box([0, 0.39, -0.51], [0.045, 0.33, 0.050], 0x805a41)
  for (const x of [-0.20, 0.20]) {
    shape.stone([x, 0.71, 0.46], [0.15, 0.14, 0.087], 0xf0dcad)
    for (const z of [-0.30, 0.29]) shape.cylinder([x * 0.8, 0.24, z], [0.11, 0.47, 0.10], 0x805e44)
  }
  return shape.finish()
})()

export const cityVehicles = {
  wagon: new CityModel()
    .box([0, 0.24, 0.09], [0.40, 0.25, 0.62], 0xb4844d)
    .box([0, 0.41, -0.075], [0.32, 0.11, 0.24], 0xe7be82)
    .box([0, 0.14, 0.46], [0.075, 0.078, 0.48], 0x755238)
    .stone([0, 0.33, 0.69], [0.32, 0.52, 0.62], 0x976f48)
    .stone([0, 0.55, 0.90], [0.19, 0.25, 0.29], 0x684d39)
    .stone([-0.27, 0.16, -0.10], [0.16, 0.33, 0.33], 0x624b3b)
    .stone([0.27, 0.16, -0.10], [0.16, 0.33, 0.33], 0x624b3b).finish(),
  car: new CityModel()
    .box([0, 0.145, 0], [0.50, 0.22, 1.04], 0xd49d5b)
    .box([0, 0.30, -0.09], [0.44, 0.18, 0.60], 0x38545f)
    .box([0, 0.40, -0.09], [0.42, 0.045, 0.49], 0xead6af)
    .box([0, 0.15, 0.52], [0.31, 0.08, 0.04], 0xffe6a3)
    .box([0, 0.15, -0.52], [0.31, 0.08, 0.04], 0xe56651).finish(),
  sail: new CityModel()
    .stone([0, 0.02, 0], [0.55, 0.23, 1.5], 0x95623c)
    .box([0, 0.38, 0], [0.033, 0.76, 0.033], 0x685247)
    .cylinder([0.07, 0.47, 0.015], [0.35, 0.61, 0.48], 0xeee0bb, 0.02).finish(),
  ship: new CityModel()
    .stone([0, 0.01, 0], [0.63, 0.27, 1.64], 0x485c68)
    .box([0, 0.115, -0.08], [0.52, 0.16, 1.12], 0x9f4d38)
    .box([0, 0.26, -0.33], [0.46, 0.20, 0.38], 0xd7d3ba)
    .box([0, 0.29, -0.127], [0.37, 0.062, 0.034], 0xffd689)
    .box([0, 0.24, 0.23], [0.43, 0.14, 0.46], 0x6a8b8b)
    .cylinder([0, 0.405, -0.42], [0.14, 0.24, 0.14], 0x757c7c).finish(),
  ferry: new CityModel()
    .stone([0, 0.025, 0], [0.78, 0.30, 1.65], 0x33515b)
    .box([0, 0.14, -0.05], [0.66, 0.14, 1.20], 0xa6553f)
    .box([0, 0.31, -0.20], [0.58, 0.25, 0.65], 0xe9d2a4)
    .box([0, 0.46, -0.20], [0.68, 0.08, 0.74], 0x38656b)
    .cylinder([0, 0.58, -0.26], [0.045, 0.32, 0.045], 0x613f37)
    .cylinder([0, 0.31, 0.51], [0.050, 0.25, 0.050], 0x613f37).finish(),
}

export const ferrySignals = new CityModel()
  .stone([0, 0.745, -0.26], [0.22, 0.20, 0.22], 0xffc15a)
  .stone([0, 0.445, 0.51], [0.18, 0.17, 0.18], 0xffae45)
  .box([-0.294, 0.35, -0.17], [0.026, 0.10, 0.35], 0xffb95a)
  .box([0.294, 0.35, -0.17], [0.026, 0.10, 0.35], 0xffb95a).finish()
