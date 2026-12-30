import { expect, it } from 'vitest'
import { generateWorld } from '../world/generate'
import { prepareInhabitants } from './inhabitants'
import { buildTerrain, dot, subtract, unit } from './terrain'

it('places a repeatable herd on walkable land near Aru and clear of every shelter', () => {
  const world = generateWorld('eyra')
  const terrain = buildTerrain(world)
  const { herd, camps } = prepareInhabitants(world, terrain)
  expect(herd.length).toBeGreaterThanOrEqual(3)
  expect(prepareInhabitants(world, terrain).herd).toEqual(herd)
  const aru = camps.find(camp => camp.tribe === 'aru')!
  const structures = camps.flatMap(camp => [camp.fire, ...camp.shelters])
  expect(aru.people.length).toBeGreaterThanOrEqual(3)
  for (const animal of herd) {
    expect(animal.route).toHaveLength(24)
    expect(animal.speed).toBeGreaterThan(0)
    expect(animal.size).toBeLessThanOrEqual(0.0176)
    for (const point of animal.route) {
      expect(Math.hypot(...point)).toBeGreaterThan(1 + world.seaLevel)
      expect(dot(unit(point), unit(aru.fire.position))).toBeGreaterThan(0.98)
      expect(Math.hypot(...subtract(point, aru.fire.position))).toBeGreaterThanOrEqual(0.053)
      expect(Math.min(...structures.map(structure => Math.hypot(...subtract(point, structure.position)))))
        .toBeGreaterThanOrEqual(0.031)
    }
  }
})
