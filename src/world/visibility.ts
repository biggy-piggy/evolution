import type { Cell, Direction, Face } from './types'

type TerrainCell = Pick<Cell, 'direction' | 'height'>

// The closest opening orbit is about 3.8 radii out. A nearer eye makes the
// ray more grazing and also covers the longer orbit distances at narrow widths.
const nearestOrbit = 3.75
const detailAllowance = 0.023
const subdivisions = 3

function smooth(t: number): number {
  const clamped = Math.max(0, Math.min(1, t))
  return clamped * clamped * (3 - 2 * clamped)
}

function offset(a: Direction, b: Direction): Direction {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function cross(a: Direction, b: Direction): Direction {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

function dot(a: Direction, b: Direction): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function intersects(origin: Direction, ray: Direction, a: Direction, b: Direction, c: Direction): boolean {
  const ab = offset(b, a)
  const ac = offset(c, a)
  const perpendicular = cross(ray, ac)
  const determinant = dot(ab, perpendicular)
  if (Math.abs(determinant) < 1e-12) return false
  const relative = offset(origin, a)
  const u = dot(relative, perpendicular) / determinant
  if (u < -1e-8 || u > 1 + 1e-8) return false
  const normal = cross(relative, ab)
  const v = dot(ray, normal) / determinant
  if (v < -1e-8 || u + v > 1 + 1e-8) return false
  const distance = dot(ac, normal) / determinant
  return distance > 1e-6 && distance < 1
}

function upperPatch(
  a: TerrainCell, b: TerrainCell, c: TerrainCell, camp: Direction, allowance: number,
): Direction[][] {
  // The conservative envelope builds up over the approach to the camp.
  // Detail near the target must not turn into a wall at the first subdivision.
  return Array.from({ length: subdivisions + 1 }, (_, i) =>
    Array.from({ length: subdivisions + 1 - i }, (_, j) => {
      const vb = i / subdivisions
      const vc = j / subdivisions
      const va = (subdivisions - i - j) / subdivisions
      const x = a.direction[0] * va + b.direction[0] * vb + c.direction[0] * vc
      const y = a.direction[1] * va + b.direction[1] * vb + c.direction[1] * vc
      const z = a.direction[2] * va + b.direction[2] * vb + c.direction[2] * vc
      const length = Math.hypot(x, y, z)
      const distanceFromCamp = Math.hypot(x / length - camp[0], y / length - camp[1], z / length - camp[2])
      const elevation = a.height * va + b.height * vb + c.height * vc
      const reliefBudget = allowance * (0.38 + 0.62 * smooth((elevation - 0.038) / 0.082))
      const margin = reliefBudget * smooth(elevation / 0.035) * smooth((1 - Math.max(va, vb, vc)) / 0.33)
        * smooth(distanceFromCamp / 0.063)
      const radius = (1 + Math.max(0, elevation + margin)) / length
      return [x * radius, y * radius, z * radius]
    }))
}

function intersectsPatch(origin: Direction, ray: Direction, rows: Direction[][]): boolean {
  for (let i = 0; i < subdivisions; i++) {
    for (let j = 0; j < subdivisions - i; j++) {
      if (intersects(origin, ray, rows[i][j], rows[i + 1][j], rows[i][j + 1])) return true
      if (i + j < subdivisions - 1
        && intersects(origin, ray, rows[i + 1][j], rows[i + 1][j + 1], rows[i][j + 1])) return true
    }
  }
  return false
}

export function campVisibility(
  cells: readonly TerrainCell[],
  faces: readonly Face[],
  allowance = detailAllowance,
): (id: number) => boolean {
  const results = new Map<number, boolean>()

  function visible(cell: TerrainCell): boolean {
    const [x, y, z] = cell.direction
    const campRadius = 1 + cell.height
    const origin: Direction = [campRadius * x, campRadius * y, campRadius * z]
    const ray = offset([0, 0, nearestOrbit], origin)
    if (dot(cell.direction, ray) <= 0) return false
    const axis = Math.abs(x) >= Math.abs(y) ? 0 : 1
    const sign = Math.sign(origin[axis])
    const projection = Math.abs(origin[axis]) / ray[2]
    const projectedRay = nearestOrbit * projection

    for (const [ia, ib, ic] of faces) {
      const a = cells[ia]
      const b = cells[ib]
      const c = cells[ic]
      if (Math.max(a.direction[2], b.direction[2], c.direction[2]) + 0.001 < origin[2] / 1.184) continue

      // Only faces crossing the plane through the viewing axis and camp can hit the ray.
      const aSide = a.direction[0] * y - a.direction[1] * x
      const bSide = b.direction[0] * y - b.direction[1] * x
      const cSide = c.direction[0] * y - c.direction[1] * x
      if (Math.min(aSide, bSide, cSide) > 1e-10 || Math.max(aSide, bSide, cSide) < -1e-10) continue

      // The projection is constant along the ray. Bound it over the face
      // cone before creating its subdivided geometry.
      const aq = sign * a.direction[axis] + projection * a.direction[2]
      const bq = sign * b.direction[axis] + projection * b.direction[2]
      const cq = sign * c.direction[axis] + projection * c.direction[2]
      const minRadius = 1 + Math.max(0, Math.min(a.height, b.height, c.height))
      const maxRadius = 1 + Math.max(0, Math.max(a.height, b.height, c.height) + allowance)
      if (Math.min(aq, bq, cq) * minRadius > projectedRay + 1e-8) continue
      const maxDot = Math.max(aq, bq, cq)
      if (maxDot < 0) continue
      const normBound = Math.sqrt(Math.max(0, Math.min(
        dot(a.direction, b.direction), dot(b.direction, c.direction), dot(c.direction, a.direction),
      )))
      if (maxDot * maxRadius < projectedRay * normBound - 1e-8) continue

      const patch = upperPatch(a, b, c, cell.direction, allowance)
      if (intersectsPatch(origin, ray, patch)) return false
    }
    return true
  }

  return id => {
    const cached = results.get(id)
    if (cached !== undefined) return cached
    const result = visible(cells[id])
    results.set(id, result)
    return result
  }
}
