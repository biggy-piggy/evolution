import { randomStream } from '../world/random'
import type { Biome, Cell, Direction, WorldMap } from '../world/types'
import type { ClimateView, Waterwork, Weather } from './protocol'

const stillWeatherThrough = 100
const firstChange = 4800
const glacialPeak = 7200
const thawStarts = 9600
const thawEnds = 12000
const seasonTicks = 300
const openingWeatherTicks = 100
const lowWater = -0.02
const forecastTicks = 47
const backgroundIce = 0.9
const halfSnowResponse = 0.05
const canalDiversion = 0.4
const damRetention = 0.5
const noWaterworks: readonly Waterwork[] = []

const forage: Record<Biome, number> = {
  ocean: 0, shallow: 0, beach: 0.24, grass: 0.72, forest: 0.81, desert: 0.19, rock: 0.15, snow: 0,
}

type RiverNetwork = Pick<Required<ClimateView>, 'rivers' | 'outlets'>

interface Season {
  tick: number
  worksKey: string
  weather: ClimateView
  exposed: readonly Cell[]
  maps: WeakSet<readonly Cell[]>
}

interface IceSample {
  cooling: number
  growth: number
  ice: number
}

interface Geography {
  regions: readonly { cell: Cell; rain: number; phase: number; period: number }[]
  initial: ClimateView & RiverNetwork
  opening?: { tick: number; weather: ClimateView }
  // Built on the first climate change to keep initialization cheap.
  ice?: readonly IceSample[]
  terrain?: { coast: readonly Cell[]; highToLow: readonly Cell[]; regionOf: Uint8Array; downhill: Int32Array }
  season?: Season
}

const geographyByWorld = new WeakMap<WorldMap, Geography>()

function normalized(value: number): number {
  return Math.min(1, Math.max(0, value))
}

function smooth(value: number): number {
  const t = normalized(value)
  return t * t * (3 - 2 * t)
}

function coolingAt(tick: number): number {
  if (tick <= glacialPeak) return smooth((tick - firstChange) / (glacialPeak - firstChange))
  return 1 - smooth((tick - thawStarts) / (thawEnds - thawStarts))
}

function temperatureAt(cell: Cell): number {
  return 29 - 35 * Math.abs(cell.direction[1]) - 105 * Math.max(0, cell.height)
}

function snowAt(temperature: number, rain: number): number {
  return smooth((3 - temperature) / 14) * (0.55 + 0.45 * rain)
}

function nearestRegion<T>(direction: Direction, regions: readonly T[], center: (region: T) => Direction): number {
  const [x, y, z] = direction
  let bestIndex = 0
  let best = -Infinity
  for (let index = 0; index < regions.length; index++) {
    const [cx, cy, cz] = center(regions[index])
    const alignment = x * cx + y * cy + z * cz
    if (alignment <= best) continue
    bestIndex = index
    best = alignment
  }
  return bestIndex
}

function regionalWeather(regions: Geography['regions'], tick: number) {
  const cooling = coolingAt(tick)
  const variation = 0.4 * smooth((tick - stillWeatherThrough) / 900) + 0.6 * smooth((tick - firstChange) / 1200)
  return regions.map(({ cell, rain, phase, period }) => {
    const temperature = temperatureAt(cell) - 9 * cooling
    const rainfall = normalized(rain + 0.22 * variation * Math.sin(tick / period * 2 * Math.PI + phase) - 0.07 * cooling)
    return { cellId: cell.id, temperature, rain: rainfall, snow: snowAt(temperature, rainfall) }
  })
}

function iceCurve(world: Geography): readonly IceSample[] {
  if (world.ice) return world.ice

  const samples: IceSample[] = []
  for (let tick = firstChange; tick <= glacialPeak; tick += seasonTicks) {
    const weather = regionalWeather(world.regions, tick)
    const snowfall = weather.reduce((sum, region) => sum + region.rain * region.snow, 0) / Math.max(1, weather.length)
    const cooling = coolingAt(tick)
    const growth = backgroundIce + (1 - backgroundIce) * snowfall / (snowfall + halfSnowResponse)
    const previous = samples.at(-1)
    const ice = previous ? previous.ice + (cooling - previous.cooling) * (previous.growth + growth) / 2 : 0
    samples.push({ cooling, growth, ice })
  }
  world.ice = samples
  return samples
}

function iceAt(base: WorldMap, tick: number): number {
  if (tick <= firstChange || tick >= thawEnds) return 0

  const curve = iceCurve(geography(base))
  const cooling = coolingAt(tick)
  if (tick >= glacialPeak) return curve.at(-1)!.ice * cooling

  // Integrate the interpolated snowfall response in the current interval. Its
  // endpoints match the cached integral, so seasonal samples never jump.
  const index = Math.floor((tick - firstChange) / seasonTicks)
  const start = curve[index]
  const end = curve[index + 1]
  const elapsed = cooling - start.cooling
  const growth = start.growth + (end.growth - start.growth) * (elapsed / (end.cooling - start.cooling))
  return start.ice + elapsed * (start.growth + growth) / 2
}

function openingWeather(world: Geography, tick: number): ClimateView {
  const sample = tick - tick % openingWeatherTicks
  if (sample <= stillWeatherThrough) return world.initial
  if (world.opening?.tick === sample) return world.opening.weather

  const weather = climateView(regionalWeather(world.regions, sample), 0, world.initial)
  world.opening = { tick: sample, weather }
  return weather
}

function riverNetwork(cells: readonly Cell[]): RiverNetwork {
  const rivers: number[] = []
  const outlets: (number | null)[] = []
  for (const cell of cells) {
    if (!cell.river) continue
    rivers.push(cell.id)
    outlets.push(cell.downstream)
  }
  return { rivers, outlets }
}

function climateView(
  regions: ClimateView['regions'], ice: number, { rivers, outlets }: RiverNetwork,
): ClimateView & RiverNetwork {
  let temperature = 0
  let rain = 0
  let snow = 0
  for (const region of regions) {
    temperature += region.temperature
    rain += region.rain
    snow += region.snow
  }
  const count = Math.max(1, regions.length)
  return { temperature: temperature / count, rain: rain / count, snow: snow / count, ice, regions, rivers, outlets }
}

function geography(base: WorldMap): Geography {
  const cached = geographyByWorld.get(base)
  if (cached) return cached

  // The generator keeps the 12 original icosahedron vertices at the head of the mesh.
  const random = randomStream(base.seed, 'regional climate', 0)
  const regions = base.cells.slice(0, 12).map(cell => ({
    cell, rain: 0.24 + 0.65 * cell.moisture, phase: 2 * Math.PI * random(), period: 2600 + 2500 * random(),
  }))
  const result = { regions, initial: climateView(regionalWeather(regions, 0), 0, riverNetwork(base.cells)) }
  geographyByWorld.set(base, result)
  return result
}

function terrainOf(base: WorldMap, world: Geography): NonNullable<Geography['terrain']> {
  if (world.terrain) return world.terrain

  const highToLow = base.cells.filter(cell => cell.height > lowWater).sort((a, b) => b.height - a.height)
  const coast = highToLow.filter(cell => cell.height <= 0).reverse()
  const regionOf = new Uint8Array(base.cells.length)
  const downhill = new Int32Array(base.cells.length).fill(-1)
  for (const cell of highToLow) {
    regionOf[cell.id] = nearestRegion(cell.direction, world.regions, region => region.cell.direction)
    let lowest = cell.height
    for (const id of cell.neighbors) {
      if (base.cells[id].height >= lowest) continue
      lowest = base.cells[id].height
      downhill[cell.id] = id
    }
  }
  world.terrain = { coast, highToLow, regionOf, downhill }
  return world.terrain
}

function biomeAt(cell: Cell, moisture: number, temperature: number, snow: number): Biome {
  if (cell.height < 0.008) return 'beach'
  if (cell.biome === 'snow' ? temperature < 2 : snow >= 0.47) return 'snow'
  if (cell.biome === 'rock' || cell.biome === 'snow') return 'rock'
  if (moisture < (cell.biome === 'desert' ? 0.34 : 0.24)) return 'desert'
  if (moisture > (cell.biome === 'forest' ? 0.52 : 0.63)) return 'forest'
  return 'grass'
}

function activeWaterworks(base: WorldMap, works: readonly Waterwork[]): ReadonlyMap<number, Waterwork> | undefined {
  if (!works.length) return undefined

  const bySource = new Map<number, Waterwork>()
  for (const work of works) {
    const { source, outlet, canal, dam } = work
    const from = base.cells[source]
    const to = base.cells[outlet]
    if ((!canal && !dam) || !from || !to || to.height >= from.height || !from.neighbors.includes(outlet)) continue

    const existing = bySource.get(source)
    if (!existing || outlet < existing.outlet) bySource.set(source, work)
    else if (outlet === existing.outlet) {
      bySource.set(source, { source, outlet, canal: canal || existing.canal, dam: dam || existing.dam })
    }
  }
  return bySource
}

function seasonAt(base: WorldMap, world: Geography, tick: number, works: readonly Waterwork[]): Season {
  const worksKey = works.length ? works.map(({ source, outlet, canal, dam }) =>
    `${source}:${outlet}:${Number(canal)}${Number(dam)}`).sort().join(';') : ''
  if (world.season?.tick === tick && world.season.worksKey === worksKey) return world.season

  const waterworks = activeWaterworks(base, works)
  const { highToLow, downhill, regionOf } = terrainOf(base, world)
  const regions = regionalWeather(world.regions, tick)
  const cooling = coolingAt(tick)
  const ice = iceAt(base, tick)
  // Keep active channels above this season's highest tide. The exposed beaches
  // can still follow the exact water level between hydrology updates.
  const highWater = lowWater * Math.min(ice, iceAt(base, tick + seasonTicks))
  const moisture = new Float64Array(base.cells.length)
  const runoff = new Float64Array(base.cells.length)
  const runoffTo = downhill.slice()
  if (waterworks) {
    for (const { source, outlet } of waterworks.values()) runoffTo[source] = outlet
  }
  const rivers = new Uint8Array(base.cells.length)
  const biomes: Biome[] = []

  for (const cell of highToLow) {
    const id = cell.id
    const region = regionOf[id]
    const rain = regions[region].rain
    const wet = moisture[id] = normalized(cell.moisture + rain - world.regions[region].rain)
    const temperature = temperatureAt(cell) - 9 * cooling
    const snow = snowAt(temperature, rain)
    biomes[id] = biomeAt(cell, wet, temperature, snow)
    if (cell.height > highWater) runoff[id] = (0.35 + wet) * (1 - 0.65 * snow)
  }

  for (const { id, height, neighbors } of highToLow) {
    if (height <= highWater) break
    const work = waterworks?.get(id)
    let next = runoffTo[id]
    const region = regionOf[id]
    if (!work && next !== -1 && height < 0.035 && regions[region].rain - world.regions[region].rain > 0.06) {
      // On wet floodplains, saturated low ground can capture flow from a
      // nearby channel. All candidate outlets still lie strictly downhill.
      let score = base.cells[next].height - 0.005 * moisture[next]
      for (const candidate of neighbors) {
        const bank = base.cells[candidate].height
        if (bank >= height || bank <= highWater) continue
        const alternative = bank - 0.005 * moisture[candidate]
        if (alternative >= score) continue
        score = alternative
        next = candidate
      }
      runoffTo[id] = next
    }
    if (next !== -1) {
      let discharge = runoff[id]
      if (work?.canal) discharge *= 1 - canalDiversion
      if (work?.dam) discharge *= 1 - damRetention
      runoff[next] += discharge
    }
    if (runoff[id] >= 3.8) rivers[id] = 1
  }

  const exposed = base.cells.slice()
  for (const cell of highToLow) {
    const { id, neighbors } = cell
    const river = rivers[id] === 1
    const freshWater = river || neighbors.some(next => rivers[next] === 1)
    const biome = biomes[id]
    const food = forage[biome] * (0.65 + 0.35 * moisture[id]) + (freshWater && forage[biome] > 0 ? 0.12 : 0)
    const downstream = runoffTo[id] === -1 ? null : runoffTo[id]
    exposed[id] = { ...cell, moisture: moisture[id], biome, river, freshWater, downstream, food }
  }

  const weather = climateView(regions, ice, riverNetwork(exposed))
  const season = { tick, worksKey, weather, exposed, maps: new WeakSet<readonly Cell[]>() }
  world.season = season
  return season
}

/** Index of the first coastal cell still above water. */
function shoreline(coast: readonly Cell[], seaLevel: number): number {
  let low = 0
  let high = coast.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (coast[middle].height <= seaLevel) low = middle + 1
    else high = middle
  }
  return low
}

export function shorelineChanged(base: WorldMap, from: number, to: number): boolean {
  if (from === to) return false

  const { coast } = terrainOf(base, geography(base))
  return shoreline(coast, from) !== shoreline(coast, to)
}

function coastAt(base: WorldMap, map: WorldMap, season: Season, coast: readonly Cell[], seaLevel: number): WorldMap {
  const wet = shoreline(coast, seaLevel)
  const sameSeason = season.maps.has(map.cells)
  const wasWet = sameSeason ? shoreline(coast, map.seaLevel) : 0
  if (sameSeason && wet === wasWet) return seaLevel === map.seaLevel ? map : { ...map, seaLevel }

  const cells = (sameSeason ? map.cells : season.exposed).slice()
  for (let index = Math.min(wet, wasWet); index < Math.max(wet, wasWet); index++) {
    const cell = coast[index]
    cells[cell.id] = index < wet ? cell : season.exposed[cell.id]
  }
  season.maps.add(cells)
  return { ...base, cells, seaLevel }
}

export function updateClimate(
  base: WorldMap, map: WorldMap, tick: number, previous?: ClimateView, works: readonly Waterwork[] = noWaterworks,
): { map: WorldMap; weather: ClimateView; nextWater: number } {
  const world = geography(base)
  if (tick <= firstChange) return { map: base, weather: openingWeather(world, tick), nextWater: base.seaLevel }

  const season = seasonAt(base, world, tick - tick % seasonTicks, works)
  const ice = iceAt(base, tick)
  const seaLevel = ice === 0 ? 0 : lowWater * ice
  // The cycle has one minimum and a plateau, so the high point lies at an endpoint.
  const nextWater = Math.max(seaLevel, lowWater * iceAt(base, tick + forecastTicks)) || 0
  const weather = season.weather.ice === ice ? season.weather
    : previous?.regions === season.weather.regions && previous.ice === ice
      && previous.rivers === season.weather.rivers && previous.outlets === season.weather.outlets ? previous
    : { ...season.weather, ice }
  return { map: coastAt(base, map, season, terrainOf(base, world).coast, seaLevel), weather, nextWater }
}

export function weatherAt(map: WorldMap, cellId: number, weather: ClimateView): Weather {
  const cell = map.cells[cellId]
  if (!cell || !weather.regions.length) {
    const { temperature, rain, snow } = weather
    return { temperature, rain, snow }
  }
  const region = weather.regions[nearestRegion(cell.direction, weather.regions, entry => map.cells[entry.cellId].direction)]
  const temperature = region.temperature + (temperatureAt(cell) - temperatureAt(map.cells[region.cellId]))
  return { temperature, rain: region.rain, snow: snowAt(temperature, region.rain) }
}
