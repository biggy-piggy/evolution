import type { WorldMap } from '../world/types'
import { add, cross, lerp, mix, rgb, scale, smooth, subtract, unit, type Terrain, type Vec3 } from './terrain'

export function weatherRiverReaches(
  world: WorldMap, ids: readonly number[], outlets?: readonly (number | null)[],
) {
  const channels = new Set(ids)
  return ids.flatMap((id, i) => {
    const from = world.cells[id]
    if (!from) return []
    if (outlets !== undefined) {
      const outlet = outlets[i]
      return [{ from, to: outlet == null ? null : world.cells[outlet] ?? null, end: 1 }]
    }

    let to = from.downstream === null ? null : world.cells[from.downstream]
    // Older frames only name channel cells. Use the original drainage and
    // reconnect exposed reaches when a downstream channel is identifiable.
    if (!to || (!channels.has(to.id) && to.height > world.seaLevel)) {
      for (const neighbor of from.neighbors) {
        const cell = world.cells[neighbor]
        if (channels.has(cell.id) && cell.height < from.height && (!to || !channels.has(to.id) || cell.height < to.height)) {
          to = cell
        }
      }
    }
    const end = to && (channels.has(to.id) || to.height <= world.seaLevel) ? 1 : 0.54
    return [{ from, to, end }]
  })
}

export function makeWeatherRivers(world: WorldMap, terrain: Terrain) {
  const cache = new Map<string, Float32Array>()
  const edge = rgb(0x475e4e)
  const water = rgb(0x519595)
  const tint = [...edge, ...water, ...edge, ...water, ...water, ...edge,
    ...water, ...water, ...water, ...water, ...water, ...water,
    ...water, ...edge, ...water, ...edge, ...edge, ...water]
  return (ids: readonly number[], outlets?: readonly (number | null)[]) => {
    const reaches = weatherRiverReaches(world, ids, outlets).flatMap(({ from, to, end }) => to ? [{ from, to, end }] : [])
    const fed = new Set(reaches.filter(reach => reach.end === 1).map(reach => reach.to.id))
    const strips = reaches.map(({ from, to, end }) => {
      const taper = !fed.has(from.id)
      const key = `${from.id}:${to.id}:${end}:${taper}`
      const saved = cache.get(key)
      if (saved) return saved

      const bank = unit(cross(from.direction, to.direction))
      const width = lerp(0.00072, 0.00155, from.moisture)
      const length = Math.hypot(...subtract(from.direction, to.direction))
      const rows: (Vec3[] | undefined)[] = []
      const segments = Math.max(12, Math.ceil(length * end * 220))
      for (let i = 0; i <= segments; i++) {
        const t = (i / segments) * end
        const bend = Math.sin(t * Math.PI * 2 + from.direction[0] * 19) * length * 0.065 * Math.sin(t * Math.PI)
        const center = add(mix(from.direction, to.direction, t), scale(bank, bend))
        const source = taper ? lerp(0.07, 1, smooth(0, 0.24, t)) : 1
        const mouth = end === 1 ? 1 : lerp(1, 0.06, smooth(end - 0.18, end, t))
        const row = [-1, -0.5, 0.5, 1].map(side => {
          const n = unit(add(center, scale(bank, side * width * source * mouth)))
          const floor = terrain.sample(n, from.id) ?? terrain.sample(n, to.id)
          return floor && scale(n, 1 + floor.height + 0.00048)
        })
        rows.push(row.every(point => point !== undefined) ? row as Vec3[] : undefined)
      }

      const vertices: number[] = []
      for (let i = 1; i < rows.length; i++) {
        const prior = rows[i - 1], next = rows[i]
        if (!prior || !next) continue
        for (let j = 0; j < 3; j++) {
          vertices.push(...prior[j], ...prior[j + 1], ...next[j], ...prior[j + 1], ...next[j + 1], ...next[j])
        }
      }
      const strip = new Float32Array(vertices)
      cache.set(key, strip)
      return strip
    })

    const positions = new Float32Array(strips.reduce((sum, strip) => sum + strip.length, 0))
    let offset = 0
    for (const strip of strips) {
      positions.set(strip, offset)
      offset += strip.length
    }
    const colors = new Float32Array(positions.length)
    for (let i = 0; i < colors.length; i += 54) {
      colors.set(tint, i)
    }
    return { positions, colors }
  }
}
