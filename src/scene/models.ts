import { IcosahedronGeometry } from 'three'
import { add, cross, lerp, randomFor, rgb, scale, subtract, unit } from './terrain'
import type { Vec3 } from './terrain'
import type { Flora } from './inhabitants'

export interface Model {
  readonly position: Float32Array
  readonly color: Float32Array
}

type Ring = readonly [height: number, x: number, z: number]

class Carving {
  private positions: number[] = []
  private colors: number[] = []

  private triangle(a: Vec3, b: Vec3, c: Vec3, tint: Vec3, shades: Vec3) {
    this.positions.push(...a, ...b, ...c)
    for (const shade of shades) this.colors.push(...scale(tint, shade))
  }

  profile(origin: Vec3, rings: readonly Ring[], sides: number, tint: number,
    random: () => number, irregularity = 0.1, axis: Vec3 = [0, 1, 0]) {
    const east = unit(cross(axis, Math.abs(axis[1]) > 0.9 ? [0, 0, 1] : [0, 1, 0]))
    const north = cross(east, axis)
    const color = rgb(tint)
    const phase = random() * Math.PI
    const lobe = Array.from({ length: sides }, () => lerp(1 - irregularity, 1 + irregularity, random()))
    const rows = rings.map(([height, x, z]) => Array.from({ length: sides }, (_, j) => {
      const t = phase + 2 * Math.PI * j / sides
      const u = Math.cos(t) * x * lobe[j], v = Math.sin(t) * z * lobe[j]
      return add(origin, add(scale(axis, height), add(scale(east, u), scale(north, v))))
    }))
    for (let i = 0; i + 1 < rows.length; i++) {
      const low = 0.64 + i / (rows.length - 1) * 0.42
      const high = low + 0.44 / (rows.length - 1)
      for (let j = 0; j < sides; j++) {
        const k = (j + 1) % sides
        const shade = lerp(0.81, 1.17, random())
        this.triangle(rows[i][j], rows[i + 1][j], rows[i][k], color, [low * shade, high * shade, low * shade])
        this.triangle(rows[i][k], rows[i + 1][j], rows[i + 1][k], color, [low * shade, high * shade, high * shade])
      }
    }
  }

  branch(from: Vec3, to: Vec3, base: number, tip: number, tint: number, random: () => number, sides = 6) {
    const offset = subtract(to, from)
    this.profile(from, [[0, base, base], [Math.hypot(...offset), tip, tip]], sides, tint, random, 0.08, unit(offset))
  }

  stone(origin: Vec3, bounds: Vec3, tint: number, random: () => number, detail = 0) {
    const geometry = new IcosahedronGeometry(1, detail)
    const vertices = geometry.getAttribute('position')
    const color = rgb(tint)
    for (let i = 0; i < vertices.count; i += 3) {
      const corners = [i, i + 1, i + 2].map(j => {
        const x = vertices.getX(j), y = vertices.getY(j), z = vertices.getZ(j)
        const rough = 1 + Math.sin(x * 13 + y * 17 + z * 23) * 0.16
        return add(origin, [x * bounds[0] * rough, y * bounds[1] * rough, z * bounds[2] * rough])
      })
      const shade = lerp(0.72, 1.21, random())
      this.triangle(corners[0], corners[1], corners[2], color, [shade, shade, shade])
    }
    geometry.dispose()
  }

  finish(): Model {
    return { position: new Float32Array(this.positions), color: new Float32Array(this.colors) }
  }
}

export function sculptPlant(kind: Flora): Model {
  const shape = new Carving()
  const random = randomFor(kind)
  if (kind === 'outcrop') {
    shape.stone([0, 0.12, 0], [0.35, 0.3, 0.26], 0x908176, random, 1)
    shape.stone([0.24, 0.04, 0.09], [0.18, 0.14, 0.19], 0x7d7168, random)
    return shape.finish()
  }
  if (kind === 'scrub') {
    for (let i = 0; i < 7; i++) {
      const angle = random() * Math.PI * 2
      const spread = lerp(0.1, 0.46, random())
      const tip: Vec3 = [Math.cos(angle) * spread, lerp(0.28, 0.58, random()), Math.sin(angle) * spread]
      shape.branch([0, -0.02, 0], tip, 0.042, 0.006, 0x55482a, random, 4)
      shape.profile(tip, [[-0.18, 0.02, 0.02], [-0.08, 0.14, 0.09], [0.04, 0.12, 0.09], [0.17, 0, 0]], 5, 0x8e9141, random, 0.3)
    }
    return shape.finish()
  }
  if (kind === 'pine') {
    shape.branch([0, -0.11, 0], [0, 0.99, 0], 0.065, 0.012, 0x67472c, random)
    for (let i = 0; i < 6; i++) {
      const y = 0.16 + i * 0.122
      const r = 0.31 - i * 0.041
      shape.profile([0, y, 0], [[0, r * 0.68, r * 0.68], [0.037, r, r], [0.13, r * 0.58, r * 0.58], [0.29, 0, 0]], 8,
        i % 2 ? 0x405e2e : 0x496632, random, 0.22)
    }
    return shape.finish()
  }
  if (kind === 'palm') {
    const crown: Vec3 = [0.16, 0.78, 0.025]
    shape.branch([0, -0.08, 0], [0.035, 0.37, 0], 0.061, 0.039, 0x8f7852, random)
    shape.branch([0.035, 0.36, 0], crown, 0.039, 0.027, 0x9b8054, random)
    for (let i = 0; i < 9; i++) {
      const angle = i / 9 * Math.PI * 2 + random() * 0.32
      const direction: Vec3 = [Math.cos(angle), 0, Math.sin(angle)]
      const leaf = add(crown, scale(direction, lerp(0.16, 0.23, random())))
      shape.profile(add(leaf, [0, 0.09, 0]), [[-0.2, 0.006, 0.005], [-0.05, 0.055, 0.018], [0.14, 0.085, 0.029], [0.29, 0, 0]], 5,
        i % 2 ? 0x607a27 : 0x83913a, random, 0.17, unit(add(direction, [0, -0.26, 0])))
    }
    return shape.finish()
  }

  const acacia = kind === 'acacia'
  const trunk = acacia ? 0x785330 : 0x5d452c
  const crown: Vec3 = [0.09, acacia ? 0.56 : 0.53, 0]
  shape.branch([0, -0.12, 0], crown, acacia ? 0.052 : 0.085, 0.023, trunk, random)
  for (let i = 0; i < (acacia ? 5 : 6); i++) {
    const angle = i * 2.4
    const reach = lerp(0.18, acacia ? 0.43 : 0.35, random())
    const bough: Vec3 = [Math.cos(angle) * reach, lerp(0.61, 0.77, random()), Math.sin(angle) * reach]
    shape.branch([0.04, 0.29 + random() * 0.16, 0], bough, 0.033, 0.012, trunk, random, 5)
    const width = lerp(0.15, 0.28, random())
    const height = acacia ? 0.11 : lerp(0.2, 0.31, random())
    shape.profile(bough, [[-height * 0.47, 0, 0], [-height * 0.2, width * 0.8, width * 0.62],
      [height * 0.17, width, width * 0.75], [height * 0.63, width * 0.68, width * 0.62], [height, 0, 0]], 8,
    acacia ? (i % 2 ? 0x8b8b31 : 0x727d28) : (i % 2 ? 0x697f32 : 0x426129), random, 0.29)
  }
  return shape.finish()
}

export function sculptShelter() {
  const shape = new Carving()
  const random = randomFor('reeds')
  shape.profile([0, 0, 0], [[-0.16, 0.59, 0.48], [0.08, 0.58, 0.47], [0.43, 0.31, 0.32], [0.66, 0.09, 0.15], [0.69, 0, 0]],
    13, 0xb48b5e, random, 0.1)
  shape.profile([0, 0, 0.421], [[-0.06, 0.18, 0.03], [0.18, 0.19, 0.033], [0.37, 0.11, 0.029], [0.42, 0, 0]],
    8, 0x43312b, random, 0)
  shape.branch([-0.25, 0.03, 0.48], [0, 0.69, 0.11], 0.025, 0.017, 0x674627, random)
  shape.branch([0.23, 0.04, 0.49], [0, 0.69, 0.11], 0.025, 0.017, 0x73532d, random)
  shape.branch([0, 0.65, -0.19], [0, 0.73, 0.25], 0.039, 0.018, 0x715031, random)
  return shape.finish()
}

export function sculptHearth() {
  const shape = new Carving()
  const random = randomFor('hearth')
  for (let i = 0; i < 9; i++) {
    const angle = i / 9 * Math.PI * 2
    shape.stone([0.46 * Math.cos(angle), 0.02, 0.43 * Math.sin(angle)], [0.16, 0.095, 0.12], 0x7b6a58, random)
  }
  shape.branch([-0.28, 0.035, -0.24], [0.34, 0.07, 0.22], 0.063, 0.052, 0x50342b, random)
  shape.branch([0.33, 0.05, -0.28], [-0.32, 0.08, 0.21], 0.06, 0.045, 0x65402a, random)
  return shape.finish()
}

export function sculptFlame() {
  const shape = new Carving()
  const random = randomFor('ember')
  shape.profile([0, 0, 0], [[0, 0.27, 0.21], [0.16, 0.33, 0.24], [0.42, 0.15, 0.15], [0.9, 0, 0]],
    9, 0xff8623, random, 0.22, unit([0.26, 1, 0.04]))
  shape.profile([-0.13, 0.015, 0.11], [[0, 0.14, 0.11], [0.18, 0.17, 0.12], [0.63, 0, 0]],
    7, 0xffd675, random, 0.25, unit([-0.34, 1, 0.22]))
  return shape.finish()
}

export function sculptWalker(animal: boolean) {
  const shape = new Carving()
  const random = randomFor(animal ? 'herd' : 'people')
  if (animal) {
    shape.stone([0, 0.56, -0.045], [0.24, 0.32, 0.49], 0x6a4835, random, 1)
    shape.stone([0, 0.62, 0.31], [0.21, 0.29, 0.22], 0x785039, random, 1)
    for (const x of [-0.135, 0.135]) {
      for (const z of [-0.32, 0.23]) shape.branch([x, 0.46, z], [x, 0.015, z + 0.045], 0.1, 0.061, 0x574030, random)
      shape.stone([x * 1.2, 0.61, 0.33], [0.11, 0.17, 0.064], 0x875d45, random)
      shape.branch([x * 0.83, 0.4, 0.45], [x * 1.1, 0.48, 0.72], 0.042, 0.01, 0xe9dcc1, random)
    }
    shape.branch([0, 0.6, 0.47], [0, 0.31, 0.59], 0.11, 0.065, 0x735341, random)
    shape.branch([0, 0.31, 0.59], [0.07, 0.27, 0.69], 0.065, 0.04, 0x735341, random)
    shape.branch([0, 0.5, -0.44], [0.03, 0.24, -0.63], 0.039, 0.012, 0x574030, random)
    return shape.finish()
  }
  const skin = 0xb48261
  shape.stone([0, 0.92, 0.025], [0.135, 0.155, 0.12], skin, random, 1)
  shape.stone([0, 0.99, -0.015], [0.13, 0.095, 0.113], 0x402c24, random)
  shape.profile([0, 0, 0], [[0.38, 0.14, 0.12], [0.54, 0.17, 0.1], [0.72, 0.21, 0.12], [0.81, 0.1, 0.08]],
    8, 0x9f7150, random)
  for (const side of [-1, 1]) {
    shape.branch([side * 0.17, 0.71, 0], [side * 0.24, 0.4, 0.07], 0.052, 0.036, skin, random)
    shape.branch([side * 0.096, 0.43, 0], [side * 0.11, 0.04, 0.025], 0.071, 0.042, 0x79523b, random)
  }
  return shape.finish()
}

export function sculptCanoe() {
  const shape = new Carving()
  const random = randomFor('canoe')
  shape.profile([0, 0, 0], [[-0.09, 0.12, 0.64], [0.02, 0.25, 0.90], [0.14, 0.31, 1.0],
    [0.14, 0.23, 0.82], [0.035, 0.10, 0.58]], 12, 0xa45525, () => 0, 0)
  for (const z of [-0.28, 0.26]) {
    shape.stone([0, 0.21, z], [0.13, 0.16, 0.10], 0x8e5028, random)
    shape.stone([0, 0.37, z], [0.075, 0.084, 0.069], 0xd7a077, random)
  }
  shape.branch([-0.44, 0.01, 0.37], [0.31, 0.32, 0.03], 0.042, 0.022, 0xf0c283, random)
  shape.branch([0.44, 0.01, -0.13], [-0.31, 0.32, -0.47], 0.042, 0.022, 0xf0c283, random)
  shape.stone([0, 0.19, 0.63], [0.09, 0.095, 0.084], 0xffca63, random)
  return shape.finish()
}
