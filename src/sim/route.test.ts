import { expect, it } from 'vitest'
import { generateWorld } from '../world/generate'
import { crossingBanks, eyra } from '../../tests/fixtures/eyra'
import { advance } from './engine'
import { updateClimate } from './climate'
import { route } from './route'

it('на стандартной Эйре возвращает путь через перешеек из 33 ячеек и северный обход из 61', () => {
  const map = generateWorld('eyra')
  const west = map.starts.find(camp => camp.tribeId === 'aru')!.cellId
  const east = map.starts.find(camp => camp.tribeId === 'neya')!.cellId
  const dry = route({ ...map, seaLevel: -0.020 }, west, east, false)!
  const wet = route(map, west, east, false)!
  expect(dry).toHaveLength(33)
  expect(wet).toHaveLength(61)
  expect(dry.some(id => map.cells[id].height < 0)).toBe(true)
  expect(wet.some(id => map.cells[id].direction[1] > 0.7)).toBe(true)
  for (const [path, level] of [[dry, -0.02], [wet, 0]] as const) {
    expect(path[0]).toBe(west)
    expect(path.at(-1)).toBe(east)
    for (const [i, id] of path.entries()) {
      expect(map.cells[id].height).toBeGreaterThan(level)
      if (i > 0) expect(map.cells[path[i - 1]].neighbors).toContain(id)
    }
  }
})

it.each(['4', '1', 'eyra'])('меняет путь Ару — Нэя после оттепели на карте %s', seed => {
  const base = generateWorld(seed, { legacy: true })
  const aru = base.starts.find(camp => camp.tribeId === 'aru')!.cellId
  const neya = base.starts.find(camp => camp.tribeId === 'neya')!.cellId
  const cold = updateClimate(base, base, 7500).map
  const warm = updateClimate(base, cold, 15000).map
  const dryPath = route(cold, aru, neya, false)
  const warmPath = route(warm, aru, neya, false)

  expect(dryPath).not.toBeNull()
  if (seed === '4') {
    expect(warmPath).toBeNull()
    expect(route(warm, aru, neya, true)?.some(id => warm.cells[id].height <= warm.seaLevel)).toBe(true)
  } else {
    expect(warmPath).not.toBeNull()
    if (seed === 'eyra') expect(warmPath!.length).toBeGreaterThan(dryPath!.length)
  }
})

it('на контрольной Эйре вода закрывает пеший путь между берегами, но оставляет южную тропу и проход для лодок', () => {
  const initial = eyra(80)
  const [west, east] = crossingBanks
  const siv = initial.map.starts.find(camp => camp.tribeId === 'siv')!.cellId
  const dry = advance(initial, 300).map
  const wet = advance(initial, 3000).map
  expect(route(dry, west, east, false)).toHaveLength(8)
  expect(route(wet, west, east, false)).toBeNull()
  expect(route(wet, west, east, true)?.some(id => wet.cells[id].height <= wet.seaLevel)).toBe(true)
  expect(route(wet, west, siv, false)).not.toBeNull()
})
