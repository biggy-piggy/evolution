import { expect, it } from 'vitest'
import { generateWorld } from '../world/generate'
import type { Cell, WorldMap } from '../world/types'
import { shorelineChanged, updateClimate, weatherAt } from './climate'
import { advance, initializeGame } from './engine'

const base = generateWorld('1', { legacy: true })
const initial = updateClimate(base, base, 0)

it('определяет смену береговой линии так же, как прямой обход всех ячеек', () => {
  const levels = Array.from({ length: 101 }, (_, index) => -0.02 * (1 - index / 100))
  const cutoff = base.cells.find(cell => cell.height > -0.019 && cell.height < -0.001)!.height
  const steps = levels.slice(1).map((level, index) => [levels[index], level])
  for (const [from, to] of [...steps, [-0.02, 0], [0, 0], [cutoff - Number.EPSILON, cutoff],
    [cutoff, cutoff + Number.EPSILON]]) {
    const changed = base.cells.some(({ height }) => (height <= from) !== (height <= to))
    expect(shorelineChanged(base, from, to)).toBe(changed)
    expect(shorelineChanged(base, to, from)).toBe(changed)
  }
})

function catchment(): WorldMap {
  // Three slopes drain into cell 3. Either of its two lower neighbors can
  // receive the flow, with cell 4 the natural outlet in this season.
  const heights = [0.091, 0.090, 0.089, 0.069, 0.030, 0.031]
  const neighbors = [[3], [3], [3], [0, 1, 2, 4, 5], [3], [3]]
  const cells = heights.map<Cell>((height, id) => ({
    ...base.cells[id], direction: [0, 0, 1], height, moisture: 0.72, neighbors: neighbors[id],
  }))
  return { ...base, cells, starts: [], faces: [] }
}

it.each([
  { canal: true, dam: false },
  { canal: false, dam: true },
])('уменьшает сток ниже сооружения $canal/$dam и сохраняет сток до сооружения', flags => {
  const world = catchment()
  const natural = updateClimate(world, world, 7500)
  expect(natural.weather.rivers).toEqual([3, 4])

  const next = updateClimate(world, natural.map, 7501, natural.weather, [{ source: 3, outlet: 4, ...flags }])
  expect(next.weather.rivers).toEqual([3])
  expect(next.weather.outlets).toEqual([4])
  expect(next.map.cells.slice(0, 4)).toEqual(natural.map.cells.slice(0, 4))
})

it('удерживает плотиной часть воды, оставшейся после отвода в канал', () => {
  const terrain = catchment()
  const world = { ...terrain, cells: terrain.cells.map(cell => ({ ...cell, moisture: 1 })) }
  const canal = { source: 3, outlet: 4, canal: true, dam: false }
  const dam = { ...canal, canal: false, dam: true }
  const onlyCanal = updateClimate(world, world, 15000, undefined, [canal])
  const onlyDam = updateClimate(world, world, 15000, undefined, [dam])
  const both = updateClimate(world, world, 15000, undefined, [{ ...canal, dam: true }])
  expect(onlyCanal.weather.rivers).toEqual([3, 4])
  expect(onlyDam.weather.rivers).toEqual([3, 4])
  expect(both.weather.rivers).toEqual([3])
})

it('удерживает выбранный при постройке сток к соседней нижней ячейке', () => {
  const world = catchment()
  const natural = updateClimate(world, world, 7500)
  const works = [
    { source: 3, outlet: 5, canal: true, dam: false },
    { source: 0, outlet: 4, canal: false, dam: true }, // Lower, but not adjacent.
    { source: 4, outlet: 3, canal: true, dam: false }, // Uphill.
  ]
  const pinned = updateClimate(world, natural.map, 7501, natural.weather, works)
  expect(pinned.map.cells[3].downstream).toBe(5)
  expect(pinned.weather.rivers).toEqual([3])
  expect(pinned.weather.outlets).toEqual([5])
  for (const cell of pinned.map.cells) {
    if (cell.downstream === null) continue
    expect(cell.neighbors).toContain(cell.downstream)
    expect(pinned.map.cells[cell.downstream].height).toBeLessThan(cell.height)
  }
  const nextSeason = updateClimate(world, pinned.map, 7800, pinned.weather, works)
  expect(nextSeason.map.cells[3].downstream).toBe(5)
})

it('переиспользует сезон по составу сооружений и пересчитывает его при изменении флагов', () => {
  const world = catchment()
  const works = [
    { source: 3, outlet: 4, canal: true, dam: false },
    { source: 0, outlet: 3, canal: false, dam: true },
  ]
  const changed = updateClimate(world, world, 7500, undefined, works)
  const copied = updateClimate(world, changed.map, 7501, changed.weather, works.map(work => ({ ...work })).reverse())
  expect(copied.map.cells).toBe(changed.map.cells)
  expect(copied.weather.rivers).toBe(changed.weather.rivers)

  const rebuilt = updateClimate(world, copied.map, 7502, copied.weather,
    [{ ...works[0], dam: true }, works[1]])
  expect(rebuilt.map.cells).not.toBe(copied.map.cells)
  const removed = updateClimate(world, rebuilt.map, 7503, rebuilt.weather, [])
  expect(removed.weather.rivers).toEqual([3, 4])
})

it('на исходном seed пустой список сооружений сохраняет естественный сезон', () => {
  const natural = updateClimate(base, base, 7500)
  const empty = updateClimate(base, natural.map, 7501, natural.weather, [])
  expect(empty.map).toBe(natural.map)
  expect(empty.weather).toBe(natural.weather)
})

it('сохраняет стартовую карту и реки до 100-го шага включительно', () => {
  const start = updateClimate(base, base, 0)
  expect(start.map).toBe(base)
  expect(start.weather.rivers).toEqual(base.cells.filter(cell => cell.river).map(cell => cell.id))
  expect(start.weather.ice).toBe(0)
  const at100 = updateClimate(base, start.map, 100, start.weather)
  expect(at100.map).toBe(base)
  expect(at100.weather).toEqual(start.weather)
})

it('меняет региональные осадки в первые восемь минут, сохраняя угодья и берег старта', () => {
  const first = updateClimate(base, initial.map, 900, initial.weather)
  const second = updateClimate(base, first.map, 2400, first.weather)
  for (const sample of [first, second]) {
    expect(sample.map).toBe(base)
    expect(sample.weather.rivers).toBe(initial.weather.rivers)
    expect(sample.weather.outlets).toBe(initial.weather.outlets)
    expect(sample.weather.ice).toBe(0)
  }
  const rain = (sample: typeof initial) => sample.weather.regions.map(({ rain }) => rain)
  expect(rain(first)).not.toEqual(rain(initial))
  expect(new Set(rain(second).map((value, index) => value - rain(first)[index])).size).toBeGreaterThan(1)
})

it.each([0, 7500, 10003])('публикует направления всех русел на шаге %i и переиспользует массивы', tick => {
  const { map, weather } = updateClimate(base, base, tick)
  const channels = map.cells.filter(cell => cell.river)
  expect(channels.length).toBeGreaterThan(0)
  expect(weather.rivers).toEqual(channels.map(cell => cell.id))
  expect(weather.outlets).toEqual(channels.map(cell => cell.downstream))

  const next = updateClimate(base, map, tick + 1, weather)
  expect(next.weather.rivers).toBe(weather.rivers)
  expect(next.weather.outlets).toBe(weather.outlets)
})

it('накапливает больше льда при усилении осадков и похолодании на той же карте', () => {
  const dry = { ...base, cells: base.cells.map(cell => ({ ...cell, moisture: 0 })) }
  const wet = { ...base, cells: base.cells.map(cell => ({ ...cell, moisture: 1 })) }
  const colder = { ...wet, cells: wet.cells.map(cell => cell.height > 0 ? { ...cell, height: cell.height + 0.08 } : cell) }
  for (const tick of [6000, 7500]) {
    const dryClimate = updateClimate(dry, dry, tick)
    const wetClimate = updateClimate(wet, wet, tick)
    const coldClimate = updateClimate(colder, colder, tick)
    expect(wetClimate.weather.ice).toBeGreaterThan(dryClimate.weather.ice)
    expect(coldClimate.weather.ice).toBeGreaterThan(wetClimate.weather.ice)
    expect(wetClimate.map.seaLevel).toBeLessThan(dryClimate.map.seaLevel)
    expect(coldClimate.map.seaLevel).toBeLessThan(wetClimate.map.seaLevel)
    expect(coldClimate.map.seaLevel).toBeGreaterThanOrEqual(-0.02)
  }
})

it('сохраняет вклад прошлых снегопадов при равном количестве снега на пике', () => {
  // The snow fraction has reached its temperature limit in both regions at
  // the peak. The higher region reaches it earlier during cooling.
  const polarWorld = (height: number) => ({
    ...base, cells: base.cells.map(cell => cell.id === 0 ? { ...cell, height } : cell),
  })
  const lower = polarWorld(0.022)
  const higher = polarWorld(0.08)
  const lowPeak = updateClimate(lower, lower, 7500).weather
  const highPeak = updateClimate(higher, higher, 7500).weather
  const snowfall = (weather: typeof lowPeak) => weather.regions.map(({ rain, snow }) => rain * snow)
  expect(snowfall(highPeak)).toEqual(snowfall(lowPeak))
  expect(highPeak.ice).toBeGreaterThan(lowPeak.ice)
})

it('возвращает те же лёд, уровень моря и прогноз при обращении к тикам в другом порядке', () => {
  const reverseWorld = { ...base }
  const ticks = [0, 4801, 5100, 6200, 7199, 7500, 9634, 11888, 15000]
  const sample = (world: typeof base, tick: number) => {
    const { map, weather, nextWater } = updateClimate(world, world, tick)
    return [weather.ice, map.seaLevel, nextWater]
  }
  const chronological = ticks.map(tick => sample(base, tick))
  for (let index = ticks.length - 1; index >= 0; index--) {
    expect(sample(reverseWorld, ticks[index])).toEqual(chronological[index])
  }
})

it('плавно опускает и возвращает море и прогнозирует наивысшую воду за 47 шагов', () => {
  let state = initial
  const levels = Array.from({ length: 18001 }, (_, tick) => {
    state = updateClimate(base, state.map, tick, state.weather)
    return [state.map.seaLevel, state.nextWater] as const
  })
  expect(levels[0][0]).toBe(0)
  expect(levels[7500][0]).toBeLessThanOrEqual(-0.018)
  expect(levels[15000][0]).toBe(0)
  for (let tick = 0; tick < levels.length; tick++) {
    const [level, nextWater] = levels[tick]
    const next = levels[Math.min(tick + 1, 18000)][0]
    if (level < -0.02 || level > 0 || Math.abs(level - next) > 0.00005) {
      throw new Error(`Резкий перепад уровня моря на шаге ${tick}`)
    }
    let highest = level
    for (let future = tick + 1; future <= Math.min(tick + 47, 18000); future++) {
      highest = Math.max(highest, levels[future][0])
    }
    if (nextWater !== highest) throw new Error(`Неверный прогноз на шаге ${tick}`)
  }
})

it('возвращает только морские биомы на затопленное побережье по мере подъёма моря', () => {
  let state = updateClimate(base, base, 7500)
  const exposed = state.map.cells.filter(cell => cell.height <= 0 && cell.height > state.map.seaLevel)
  expect(exposed.length).toBeGreaterThan(0)
  expect(exposed.every(cell => cell.biome === 'beach')).toBe(true)

  for (const tick of [10003, 10521, 11877, 12000]) {
    state = updateClimate(base, state.map, tick, state.weather)
    const underwater = state.map.cells.filter(cell => cell.height <= state.map.seaLevel)
    expect(underwater.length).toBeGreaterThan(0)
    expect(underwater.every(cell => (cell.biome === 'shallow' || cell.biome === 'ocean')
      && !cell.river && !cell.freshWater && cell.food === 0)).toBe(true)
    expect(state.weather.rivers.every(id => state.map.cells[id].height > state.map.seaLevel)).toBe(true)
  }
  expect(state.map.seaLevel).toBe(0)
  expect(exposed.every(cell => state.map.cells[cell.id].biome === base.cells[cell.id].biome)).toBe(true)
})

it('пересчитывает осадки, биомы, реки и корм по регионам, сохраняя исходную географию', () => {
  const cold = updateClimate(base, initial.map, 7500)
  expect(cold.weather.ice).toBeGreaterThanOrEqual(0.9)
  expect(cold.weather.regions.length).toBeGreaterThan(1)
  const rain = cold.weather.regions.map(region => {
    const local = weatherAt(cold.map, region.cellId, cold.weather)
    expect(local).toMatchObject({ temperature: region.temperature, rain: region.rain, snow: region.snow })
    expect(local.rain).toBeGreaterThanOrEqual(0)
    expect(local.rain).toBeLessThanOrEqual(1)
    expect(local.snow).toBeGreaterThanOrEqual(0)
    expect(local.snow).toBeLessThanOrEqual(1)
    return local.rain
  })
  expect(new Set(rain).size).toBeGreaterThan(1)
  expect(rain).not.toEqual(initial.weather.regions.map(region => region.rain))
  const inlandRivers = cold.weather.rivers.filter(id => base.cells[id].height > 0)
  expect(inlandRivers).not.toEqual(initial.weather.rivers)
  expect(cold.weather.rivers.length).toBeGreaterThan(0)
  expect(cold.weather.rivers).toEqual(cold.map.cells.filter(cell => cell.river).map(cell => cell.id))
  expect(cold.weather.rivers.every(id => cold.map.cells[id].height > cold.map.seaLevel)).toBe(true)
  expect(inlandRivers.some(id => {
    const cell = cold.map.cells[id]
    return base.cells[id].river && cell.downstream !== base.cells[id].downstream
      && cell.downstream !== null && cell.neighbors.includes(cell.downstream)
      && cold.map.cells[cell.downstream].height < cell.height
  })).toBe(true)
  const changingLand = cold.map.cells.filter(cell => {
    const original = base.cells[cell.id]
    return original.height > 0 && cell.biome !== original.biome && cell.food !== original.food
  })
  expect(changingLand.length).toBeGreaterThan(0)
  expect(cold.map.cells.some(cell => {
    const original = base.cells[cell.id]
    return cell.height > 0 && cell.biome === original.biome && original.freshWater
      && !cell.freshWater && cell.food > 0 && cell.food < original.food
  })).toBe(true)
  expect(cold.map.cells.every(cell => cell.height === base.cells[cell.id].height)).toBe(true)
  expect(cold.map.faces).toBe(base.faces)
  expect(cold.map.starts).toBe(base.starts)
  expect(updateClimate(base, cold.map, 7500)).toEqual(cold)
  const following = updateClimate(base, cold.map, 7501, cold.weather)
  expect(following.map.cells).toBe(cold.map.cells)
  expect(following.weather).toBe(cold.weather)
})

it('даёт четырём общинам с бедными стоянками на seed=1 вернуться с провизией по правилам B', () => {
  let state = initializeGame(base)
  let climate = initial
  const poorCamps = base.starts.filter(({ cellId }) => base.cells[cellId].food < 0.4)
  const visited = new Set<string>()
  const fed = new Set<string>()
  let leastFood = Infinity
  for (let tick = 1; tick <= 4800; tick++) {
    climate = updateClimate(base, climate.map, tick, climate.weather)
    state = advance({ ...state, map: climate.map, seaLevel: climate.map.seaLevel }, 1)
    for (const group of state.communities) {
      leastFood = Math.min(leastFood, group.food)
      const { cellId: home } = base.starts.find(start => start.tribeId === group.tribeId)!
      if (group.nextCellId === null && state.map.cells[group.cellId].food > base.cells[home].food + 0.2) {
        visited.add(group.tribeId)
      }
      if (visited.has(group.tribeId) && group.cellId === home && group.food > 18) fed.add(group.tribeId)
    }
  }
  expect(leastFood).toBeGreaterThan(0)
  expect(poorCamps).toHaveLength(4)
  expect(poorCamps.filter(camp => !fed.has(camp.tribeId))).toEqual([])
})
