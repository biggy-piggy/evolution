import type { Cell, WorldMap } from '../world/types'
import { add, cross, dot, lerp, mix, rgb, scale, smooth, subtract, unit } from './terrain'
import type { Terrain, Vec3 } from './terrain'

interface Reach {
  readonly from: Cell
  readonly to: Cell
  readonly flow: number
  readonly downstreamFlow: number
  readonly hasSource: boolean
}

export function riverReaches(world: WorldMap): readonly Reach[] {
  const cells = new Map(world.cells.map(cell => [cell.id, cell]))
  const land = world.cells.filter(cell => cell.height > world.seaLevel)
    .sort((a, b) => a.height - b.height)
  const outlets = new Map<number, number>()
  const flow = new Map<number, number>()

  for (const cell of land) {
    const next = cell.downstream == null ? undefined : cells.get(cell.downstream)
    if (!next || next.height >= cell.height) continue
    const to = next.height <= world.seaLevel ? next.id : outlets.get(next.id)
    if (to !== undefined) outlets.set(cell.id, to)
  }
  for (let i = land.length - 1; i >= 0; i--) {
    const cell = land[i]
    if (cell.downstream == null || !outlets.has(cell.id)) continue
    const amount = (flow.get(cell.id) ?? 0) + 0.32 + cell.moisture
    flow.set(cell.id, amount)
    flow.set(cell.downstream, (flow.get(cell.downstream) ?? 0) + amount)
  }

  const river = new Map<number, Cell>()
  const fed = new Set<number>()
  for (const cell of land) {
    if (!cell.river || cell.downstream == null || (flow.get(cell.id) ?? 0) < 12 || !outlets.has(cell.id)) continue
    river.set(cell.id, cells.get(cell.downstream)!)
  }
  for (const [source, next] of river) {
    if (next.height <= world.seaLevel || river.has(next.id)) fed.add(next.id)
    else river.delete(source)
  }
  // Propagation along the downhill graph preserves the whole lower river. A
  // reach without either an appreciable catchment or a visible feeder is a seep.
  for (const [source, next] of river) {
    if (!fed.has(source) && next.height <= world.seaLevel && (flow.get(source) ?? 0) < 26) river.delete(source)
  }
  const reaches: Reach[] = []
  for (const [id, to] of river) {
    const from = cells.get(id)!
    reaches.push({ from, to, flow: flow.get(id)!, downstreamFlow: flow.get(to.id)!, hasSource: !fed.has(id) })
  }
  return reaches
}

export function buildRivers(world: WorldMap, terrain: Terrain) {
  const positions: number[] = []
  const colors: number[] = []
  const reaches = riverReaches(world)
  const dominant = new Map<number, Reach>()
  const directed = new Map(reaches.map(reach => [reach.from.id, reach.to.direction]))
  const edgeTint = rgb(0x466759)
  const surfaceTint = rgb(0x547f7c)
  const deltaTint = rgb(0x518e89)
  for (const reach of reaches) {
    const current = dominant.get(reach.to.id)
    if (!current || current.flow < reach.flow) dominant.set(reach.to.id, reach)
  }

  for (const { from, to, flow, downstreamFlow, hasSource } of reaches) {
    const bank = unit(cross(from.direction, to.direction))
    const segment = subtract(to.direction, from.direction)
    const length = Math.hypot(...segment)
    const prior = dominant.get(from.id)
    const next = directed.get(to.id)
    const tangentA = prior ? unit(subtract(to.direction, prior.from.direction)) : unit(segment)
    const tangentB = next ? unit(subtract(next, from.direction)) : unit(segment)
    const startWidth = Math.min(0.0016, 0.00029 + Math.sqrt(flow) * 0.000083)
    const endWidth = Math.min(0.0026, 0.00029 + Math.sqrt(downstreamFlow) * 0.000083)
    let previous: readonly Vec3[] | undefined

    function quad(a: Vec3, b: Vec3, c: Vec3, d: Vec3, ac: Vec3, bc: Vec3) {
      positions.push(...a, ...b, ...c, ...b, ...d, ...c)
      colors.push(...ac, ...bc, ...ac, ...bc, ...bc, ...ac)
    }

    for (let i = 0; i <= 28; i++) {
      const t = i / 28
      const taper = hasSource ? lerp(0.02, 1, smooth(0, 0.4, t)) : 1
      const curvature = (dot(tangentA, bank) * (1 - t) - dot(tangentB, bank) * t) * 0.41
        + Math.sin(t * Math.PI * 2 + from.direction[0] * 16) * 0.065
      const center = add(mix(from.direction, to.direction, t), scale(bank, length * t * (1 - t) * curvature))
      const halfWidth = lerp(startWidth, endWidth, t) * taper
      const row = [-1, -0.46, 0.46, 1].map(side => {
        const n = unit(add(center, scale(bank, side * halfWidth)))
        const ground = terrain.sample(n, from.id) ?? terrain.sample(n, to.id)
        return ground && scale(n, 1 + Math.max(world.seaLevel - 0.00035, ground.height) + 0.00054)
      })
      if (row.some(point => !point)) continue
      const pair = row as Vec3[]
      const centerTint = to.height < world.seaLevel ? mix(surfaceTint, deltaTint, t) : surfaceTint
      if (previous) {
        quad(previous[0], previous[1], pair[0], pair[1], edgeTint, centerTint)
        quad(previous[1], previous[2], pair[1], pair[2], centerTint, centerTint)
        quad(previous[2], previous[3], pair[2], pair[3], centerTint, edgeTint)
      }
      previous = pair
      if (Math.hypot(...pair[1]) <= 1 + world.seaLevel + 0.00022) break
    }
  }
  return { positions: new Float32Array(positions), colors: new Float32Array(colors) }
}
