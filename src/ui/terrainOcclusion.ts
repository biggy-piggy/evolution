import { Ray, Vector3, type BufferAttribute, type BufferGeometry, type InterleavedBufferAttribute } from 'three'

const trianglesPerBlock = 32
const coordinatesPerBox = 6

type Positions = BufferAttribute | InterleavedBufferAttribute

const cache = new WeakMap<BufferGeometry, {
  positions: Positions | undefined
  indices: BufferAttribute | null
  positionVersion: number
  indexVersion: number
  blocksRay: ReturnType<typeof indexTerrain>
}>()

export function buildTerrainOcclusion(geometry: BufferGeometry) {
  const positions = geometry.getAttribute('position')
  const indices = geometry.getIndex()
  const positionVersion = positions ? ('data' in positions ? positions.data.version : positions.version) : -1
  const indexVersion = indices?.version ?? -1
  const previous = cache.get(geometry)
  if (previous && previous.positions === positions && previous.indices === indices
    && previous.positionVersion === positionVersion && previous.indexVersion === indexVersion) return previous.blocksRay

  const blocksRay = positions ? indexTerrain(positions, indices) : null
  cache.set(geometry, { positions, indices, positionVersion, indexVersion, blocksRay })
  return blocksRay
}

/** The terrain emits neighboring triangles consecutively. Keep its index and bound each run. */
function indexTerrain(positions: Positions, indices: BufferAttribute | null) {
  const triangleCount = Math.floor((indices?.count ?? positions.count) / 3)
  if (triangleCount === 0) return null

  const blockCount = Math.ceil(triangleCount / trianglesPerBlock)
  const blocks = Uint32Array.from({ length: blockCount }, (_, index) => index)
  const blockBounds = new Float64Array(blockCount * coordinatesPerBox)
  const vertex = new Vector3()
  const vertexIndex = (index: number) => indices ? indices.getX(index) : index

  for (const block of blocks) {
    const base = block * coordinatesPerBox
    const first = block * trianglesPerBlock
    const last = Math.min(first + trianglesPerBlock, triangleCount)
    blockBounds.fill(Infinity, base, base + 3)
    blockBounds.fill(-Infinity, base + 3, base + coordinatesPerBox)
    for (let index = first * 3; index < last * 3; index++) {
      vertex.fromBufferAttribute(positions, vertexIndex(index))
      for (let axis = 0; axis < 3; axis++) {
        const coordinate = vertex.getComponent(axis)
        blockBounds[base + axis] = Math.min(blockBounds[base + axis], coordinate)
        blockBounds[base + axis + 3] = Math.max(blockBounds[base + axis + 3], coordinate)
      }
    }
  }

  const nodeCount = 2 * blockCount - 1
  const bounds = new Float64Array(nodeCount * coordinatesPerBox)
  const child = new Int32Array(nodeCount)
  let nextNode = 0

  function subdivide(from: number, to: number) {
    const node = nextNode++
    const base = node * coordinatesPerBox
    bounds.fill(Infinity, base, base + 3)
    bounds.fill(-Infinity, base + 3, base + coordinatesPerBox)
    for (let index = from; index < to; index++) {
      const block = blocks[index] * coordinatesPerBox
      for (let axis = 0; axis < 3; axis++) {
        bounds[base + axis] = Math.min(bounds[base + axis], blockBounds[block + axis])
        bounds[base + axis + 3] = Math.max(bounds[base + axis + 3], blockBounds[block + axis + 3])
      }
    }
    if (to - from === 1) {
      child[node] = -blocks[from] - 1
      return node
    }

    let axis = 0
    for (let next = 1; next < 3; next++) {
      if (bounds[base + next + 3] - bounds[base + next] > bounds[base + axis + 3] - bounds[base + axis]) axis = next
    }
    const center = (block: number) => blockBounds[block * coordinatesPerBox + axis]
      + blockBounds[block * coordinatesPerBox + axis + 3]
    blocks.subarray(from, to).sort((a, b) => center(a) - center(b))
    const middle = Math.floor((from + to) / 2)
    subdivide(from, middle)
    child[node] = subdivide(middle, to)
    return node
  }
  subdivide(0, blockCount)

  const ray = new Ray()
  const a = new Vector3()
  const b = new Vector3()
  const c = new Vector3()
  const hit = new Vector3()

  function intersectsBox(node: number, distance: number) {
    let entry = 0
    let exit = distance
    const base = node * coordinatesPerBox
    for (let axis = 0; axis < 3; axis++) {
      const start = ray.origin.getComponent(axis)
      const direction = ray.direction.getComponent(axis)
      const min = bounds[base + axis]
      const max = bounds[base + axis + 3]
      if (direction === 0) {
        if (start < min || start > max) return false
        continue
      }

      const t1 = (min - start) / direction
      const t2 = (max - start) / direction
      entry = Math.max(entry, Math.min(t1, t2))
      exit = Math.min(exit, Math.max(t1, t2))
      if (entry > exit) return false
    }
    return true
  }

  function intersectsNode(node: number, distance: number): boolean {
    if (!intersectsBox(node, distance)) return false
    const branch = child[node]
    if (branch >= 0) return intersectsNode(node + 1, distance) || intersectsNode(branch, distance)

    const first = (-branch - 1) * trianglesPerBlock
    const last = Math.min(first + trianglesPerBlock, triangleCount)
    for (let index = first * 3; index < last * 3; index += 3) {
      a.fromBufferAttribute(positions, vertexIndex(index))
      b.fromBufferAttribute(positions, vertexIndex(index + 1))
      c.fromBufferAttribute(positions, vertexIndex(index + 2))
      if (ray.intersectTriangle(a, b, c, false, hit) && hit.distanceToSquared(ray.origin) < distance * distance) return true
    }
    return false
  }

  return (origin: Vector3, target: Vector3) => {
    ray.origin.copy(origin)
    ray.direction.subVectors(target, origin)
    const length = ray.direction.length()
    if (length <= 0.0001) return false
    ray.direction.divideScalar(length)
    return intersectsNode(0, length - 0.0001)
  }
}
