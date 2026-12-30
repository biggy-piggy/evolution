import type { Direction, Face } from './types'

function unit(x: number, y: number, z: number): Direction {
  // Math.hypot rounds differently across engines, moving cells across climate
  // boundaries. Keep the original mesh's scaled, compensated sum of squares.
  const scale = Math.max(Math.abs(x), Math.abs(y), Math.abs(z))
  const xx = (x / scale) ** 2
  const yy = (y / scale) ** 2
  const zz = (z / scale) ** 2
  const xy = xx + yy
  const roundingError = (xy - xx) - yy
  const length = scale * Math.sqrt(xy + (zz - roundingError))
  return Object.freeze([x / length, y / length, z / length] as const)
}

function buildIcosphere() {
  const phi = (1 + Math.sqrt(5)) / 2
  const directions = [
    unit(-1, phi, 0), unit(1, phi, 0), unit(-1, -phi, 0), unit(1, -phi, 0),
    unit(0, -1, phi), unit(0, 1, phi), unit(0, -1, -phi), unit(0, 1, -phi),
    unit(phi, 0, -1), unit(phi, 0, 1), unit(-phi, 0, -1), unit(-phi, 0, 1),
  ]
  let faces: Face[] = [
    [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
    [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
    [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
  ]

  for (let level = 0; level < 5; level++) {
    const midpointIds = new Map<number, number>()
    const stride = directions.length
    function midpoint(a: number, b: number): number {
      const key = Math.min(a, b) * stride + Math.max(a, b)
      const existing = midpointIds.get(key)
      if (existing !== undefined) return existing
      const [ax, ay, az] = directions[a]
      const [bx, by, bz] = directions[b]
      const id = directions.push(unit(ax + bx, ay + by, az + bz)) - 1
      midpointIds.set(key, id)
      return id
    }

    const children: Face[] = []
    for (const [a, b, c] of faces) {
      const ab = midpoint(a, b)
      const bc = midpoint(b, c)
      const ca = midpoint(c, a)
      children.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca])
    }
    faces = children
  }

  const edges = directions.map(() => new Set<number>())
  for (const [a, b, c] of faces) {
    edges[a].add(b).add(c)
    edges[b].add(c).add(a)
    edges[c].add(a).add(b)
  }
  return {
    directions: Object.freeze(directions),
    faces: Object.freeze(faces.map(face => Object.freeze(face))),
    neighbors: Object.freeze(edges.map(ids => Object.freeze([...ids].sort((a, b) => a - b)))),
  }
}

export const icosphere = buildIcosphere()
