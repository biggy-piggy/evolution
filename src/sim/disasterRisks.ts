import type { Cell, TribeId, WorldMap } from '../world/types'
import { weatherAt } from './climate'
import type { SimState } from './engine'
import type { ClimateView, CrisisKind } from './protocol'
import { nearby } from './societyTravel'
import { waterDisputes } from './conflict'

export interface RiskFactors {
  fault: boolean
  volcano: boolean
  underwaterQuake: boolean
  lowCoast: boolean
  drought: boolean
  forest: boolean
  flood: boolean
  operatingPlant: boolean
  dam: boolean
  reservoirFull: boolean
  resourceConflict: boolean
}

export function eligibleCrises(region: RiskFactors): CrisisKind[] {
  const kinds: CrisisKind[] = []
  if (region.fault) kinds.push('earthquake')
  if (region.volcano) kinds.push('eruption')
  if (region.underwaterQuake && region.lowCoast) kinds.push('tsunami')
  if (region.flood) kinds.push('flood')
  if (region.drought && region.forest) kinds.push('fire')
  if (region.resourceConflict) kinds.push('war')
  if (region.dam && region.reservoirFull) kinds.push('damBreak')
  if (region.operatingPlant) kinds.push('plantAccident')
  return kinds
}

export const modern = 15000

export interface Candidate {
  kind: CrisisKind
  tribeId: TribeId
  other?: TribeId
  otherHome?: number
  home?: number
  cellId: number
  cells: readonly number[]
  pressure?: number
  offshore?: number
}

interface RainSample {
  readonly site: number
  readonly rain: number
  readonly upstream: number
}

export type RainSamples = Readonly<Partial<Record<TribeId, RainSample>>>

function downstream(map: WorldMap, source: number, outlet: number | null, limit: number): number[] {
  const cells = [source]
  let next = outlet
  while (next !== null && cells.length < limit && map.cells[next]?.height > map.seaLevel && !cells.includes(next)) {
    cells.push(next)
    next = map.cells[next].downstream
  }
  return cells
}

export function sampleRisks(
  state: SimState, map: WorldMap, weather: ClimateView, tick: number, pastRain: RainSamples,
): { rain: RainSamples; candidates: Candidate[] } {
  const rain: Partial<Record<TribeId, RainSample>> = {}
  const candidates: Candidate[] = []
  const terrain = state.geography ?? map
  const wet = (id: number) => map.cells[id].height <= map.seaLevel
  for (const group of state.communities) {
    const { tribeId, home, society, population } = group
    if (!population || !society || society.mergedInto || wet(home)) continue
    const site = map.cells[home]
    const ring = [...nearby(map, home, 2, () => true).keys()].map(id => map.cells[id])
    const local = weatherAt(map, home, weather)
    const waterwork = society.waterworks
    const damSite = waterwork && society.buildings.includes('dam') ? map.cells[waterwork.source] : undefined
    const upstream = damSite ? [damSite, ...damSite.neighbors.map(id => map.cells[id])
      .filter(cell => cell.downstream === damSite.id)] : []
    const upstreamRain = upstream.reduce((sum, cell) => sum + weatherAt(map, cell.id, weather).rain, 0)
      / Math.max(1, upstream.length)
    const previous = pastRain[tribeId]?.site === home ? pastRain[tribeId] : undefined
    rain[tribeId] = { site: home, rain: local.rain, upstream: upstreamRain }
    const river = [site, ...site.neighbors.map(id => map.cells[id])].find(cell => cell.river && !wet(cell.id))
    const rock = ring.filter(cell => !wet(cell.id) && terrain.cells[cell.id].biome === 'rock')
    const ridge = rock.find(cell => cell.neighbors.some(id => cell.height - map.cells[id].height >= 0.021))
    // The generator has no plate or magma layer. A steep isolated summit and
    // submarine relief stand in for local volcanic and offshore fault zones.
    const summit = rock.find(cell => cell.height >= 0.08 && cell.geology !== 'red-sandstone'
      && cell.neighbors.every(id => map.cells[id].height < cell.height))
    const offshore = ring.find(cell => wet(cell.id) && (cell.height <= map.seaLevel - 0.033
      || cell.neighbors.some(id => wet(id) && cell.height - map.cells[id].height >= 0.023)))
    const coast = [society.port === undefined ? site : map.cells[society.port], site]
      .find(cell => cell && !wet(cell.id) && cell.height - map.seaLevel <= 0.023 && cell.neighbors.some(wet))
    const forest = ring.find(cell => !wet(cell.id) && terrain.cells[cell.id].biome === 'forest')
    const prolongedRain = previous !== undefined && local.temperature > 3 && local.snow < 0.5
      && ((local.rain >= 0.74 && previous.rain >= 0.71) || (local.rain >= 0.72 && local.rain - previous.rain >= 0.09))
    const kinds = eligibleCrises({
      fault: !!ridge, volcano: !!summit, underwaterQuake: !!offshore, lowCoast: !!coast,
      drought: previous !== undefined && previous.rain <= 0.51 && local.rain <= 0.48 && local.temperature > 16,
      forest: !!forest, flood: !!river && prolongedRain && site.height - river.height <= 0.017,
      dam: !!damSite && !wet(damSite.id),
      reservoirFull: previous !== undefined && previous.upstream >= 0.76 && upstreamRain >= 0.82 && local.snow < 0.5,
      operatingPlant: tick >= modern && society.nuclear === 'operating', resourceConflict: false,
    })
    for (const kind of kinds) {
      let epicenter: Cell = site
      let cells = [home]
      switch (kind) {
        case 'earthquake':
          epicenter = ridge!
          cells = [home, ...rock.slice(0, 3).map(cell => cell.id)]
          break
        case 'eruption':
          epicenter = summit!
          cells = [home, ...summit!.neighbors.filter(id => !wet(id) && map.cells[id].height >= 0.045), epicenter.id]
          break
        case 'tsunami':
          epicenter = coast!
          cells = [epicenter.id, ...epicenter.neighbors.filter(id => !wet(id) && map.cells[id].height - map.seaLevel <= 0.018)]
          break
        case 'flood':
          epicenter = river!
          cells = [home, ...downstream(map, epicenter.id, epicenter.downstream, 4)]
          break
        case 'fire':
          epicenter = forest!
          cells = [home, epicenter.id, ...forest!.neighbors.filter(id => !wet(id) && terrain.cells[id].biome === 'forest')]
          break
        case 'damBreak':
          epicenter = damSite!
          cells = downstream(map, epicenter.id, waterwork!.outlet, 5)
          break
        case 'plantAccident':
          cells = [home, ...site.neighbors.filter(id => !wet(id)).slice(0, 2)]
          break
      }
      const stressed = group.food < population * 0.85 || group.mood === 'Тревога'
      candidates.push({
        kind, tribeId, home, cellId: epicenter.id, cells: [...new Set(cells)],
        ...(kind === 'tsunami' && { offshore: offshore!.id }),
        ...(kind === 'plantAccident' && stressed && { pressure: 2 }),
      })
    }
  }
  if (tick >= 9000) {
    for (const { first, second, cellId, pressure } of waterDisputes(state.communities, state.links ?? [], map, weather)) {
      candidates.push({ kind: 'war', tribeId: first.tribeId, home: first.home, other: second.tribeId, otherHome: second.home, cellId, cells: [cellId], pressure })
    }
  }
  return { rain, candidates }
}
