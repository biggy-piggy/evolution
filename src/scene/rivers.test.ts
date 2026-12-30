import { expect, it } from 'vitest'
import { generateWorld } from '../world/generate'
import { buildRivers, riverReaches } from './rivers'
import { buildTerrain } from './terrain'

it('renders repeatable seaward rivers and excludes disconnected inland reaches', () => {
  const world = generateWorld('eyra')
  const reaches = riverReaches(world)
  const bySource = new Map(reaches.map(reach => [reach.from.id, reach.to]))
  const terrain = buildTerrain(world)
  const rivers = buildRivers(world, terrain)
  expect(reaches.length).toBeGreaterThan(0)
  expect(rivers.positions.length).toBeGreaterThan(0)
  expect(rivers.positions.length).toBe(rivers.colors.length)
  expect(reaches.some(reach => reach.hasSource && reach.to.height > world.seaLevel)).toBe(true)
  expect(riverReaches(generateWorld('eyra'))).toEqual(reaches)

  for (const { from, to } of reaches) {
    expect(from.neighbors).toContain(to.id)
    expect(to.height).toBeLessThan(from.height)
    let current = to
    const visited = new Set([from.id])
    while (current.height > world.seaLevel) {
      expect(visited.has(current.id)).toBe(false)
      visited.add(current.id)
      const downstream = bySource.get(current.id)
      expect(downstream).toBeDefined()
      current = downstream!
    }
  }
})
