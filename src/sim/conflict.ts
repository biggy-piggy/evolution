import { weatherAt } from './climate'
import type { ClimateView, Connection } from './protocol'
import type { Settlement } from './settlements'
import type { Cell, WorldMap } from '../world/types'
import { trustBetween } from './society'
import { nearby } from './societyTravel'

export interface WaterDispute {
  readonly first: Settlement
  readonly second: Settlement
  readonly cellId: number
  readonly pressure: number
}

function catchment(home: number, map: WorldMap, reach: number): Set<number> {
  const rivers = new Set<number>()
  const accessible = nearby(map, home, reach, id => map.cells[id].height > map.seaLevel)
  for (const id of accessible.keys()) {
    if (!map.cells[id].river || map.cells[id].height <= map.seaLevel) continue
    let at: number | null = id
    for (let distance = 0; at !== null && distance < 30; distance++) {
      const cell: Cell = map.cells[at]
      if (!cell.river || cell.height <= map.seaLevel) break
      rivers.add(at)
      at = cell.downstream
    }
  }
  return rivers
}

function connects(link: Connection, from: Settlement, to: Settlement): boolean {
  return link.from === from.tribeId && link.path[0] === from.home
    && link.to === to.tribeId && link.path.at(-1) === to.home
}

export function waterDisputes(
  groups: readonly Settlement[], links: readonly Connection[], map: WorldMap, weather: ClimateView,
): WaterDispute[] {
  const claimants = groups.filter(group => group.society && group.population > 0 && !group.society.mergedInto
    && group.society.buildings.some(building => building === 'village' || building === 'town' || building === 'city')
    && map.cells[group.home].height > map.seaLevel)
    .map(group => ({ group, rivers: catchment(group.home, map, group.society!.buildings.includes('city') ? 26 : 15), rain: weatherAt(map, group.home, weather).rain }))
  const disputes: WaterDispute[] = []
  for (const [index, { group: first, rivers, rain }] of claimants.entries()) {
    for (const { group: second, rivers: otherRivers, rain: otherRain } of claimants.slice(index + 1)) {
      if (first.tribeId === second.tribeId) continue
      const reserves = (first.food / first.population + second.food / second.population) / 2
      const diversion = [first, second].some(group => group.society?.waterworks
        && group.society.buildings.includes('canal') && otherRivers.has(group.society.waterworks.source)
        && rivers.has(group.society.waterworks.source))
      const dry = Math.min(rain, otherRain)
      if (dry >= (diversion ? 0.55 : 0.48) || (reserves >= 2.8 && dry >= 0.38 && !diversion)) continue
      const cellId = [...rivers].find(id => otherRivers.has(id) && weatherAt(map, id, weather).rain < (diversion ? 0.58 : 0.51))
      if (cellId === undefined) continue
      const relations = trustBetween(first, second) + trustBetween(second, first)
      const route = links.find(link => connects(link, first, second) || connects(link, second, first))
      if (relations >= 1 || (relations >= 0 && route && !route.closed && route.trips >= 3)) continue
      const anger = Number(first.mood === 'Гнев') + Number(second.mood === 'Гнев')
      const pressure = 1.4 - reserves * 0.22 - relations * 0.18 + anger * 0.24 + (diversion ? 0.2 : 0)
      disputes.push({ first, second, cellId, pressure: Math.max(0.35, pressure) })
    }
  }
  return disputes
}
