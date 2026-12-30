import type { WorldMap } from '../world/types'
import type { Chronicle } from './events'
import { build, learn } from './knowledge'
import { foodCapacity, foundSociety } from './population'
import type { DevelopedSettlement } from './population'
import type { ClimateView, Connection } from './protocol'
import { isDry } from './route'
import type { Settlement } from './settlements'
import { trustBetween, welcomes } from './society'
import { connect, nearCoast } from './societyTrade'
import { live } from './societyTravel'

export function foundSocieties(map: WorldMap, weather: ClimateView, groups: readonly Settlement[]): readonly Settlement[] {
  return groups.map(group => foundSociety(group, map, weather))
}

function receiveRefugees(groups: DevelopedSettlement[], map: WorldMap, log: Chronicle): void {
  for (const [index, guest] of groups.entries()) {
    if (guest.population === 0 || guest.nextCellId !== null || !isDry(map, guest.cellId)
      || (guest.task !== 'refuge' && guest.task !== 'detour') || guest.food >= guest.population * 0.55) continue
    const hostIndex = groups.findIndex(host => host.tribeId !== guest.tribeId && host.population > 0
      && host.home === guest.cellId && host.cellId === guest.cellId
      // A neutral host can still admit an exhausted refugee already at its door.
      && (welcomes(host, guest) || (trustBetween(host, guest) === 0 && host.food > host.population * 0.85)))
    if (hostIndex === -1) continue
    const host = groups[hostIndex]
    const population = host.population + guest.population
    const shelter = {
      ...host, population, mood: 'Надежда', reason: 'Поселение приняло соседей и разделило с ними запасы.',
      society: { ...host.society,
        ancestry: [...new Set([...host.society.ancestry, ...guest.society.ancestry])],
        skills: [...new Set([...host.society.skills, ...guest.society.skills])],
        adaptation: (host.society.adaptation * host.population + guest.society.adaptation * guest.population) / population,
      },
      development: { ...host.development, materials: host.development.materials + guest.development.materials,
        populationRemainder: host.development.populationRemainder + guest.development.populationRemainder },
      trust: [...new Set([...host.trust, ...guest.trust, guest.tribeId])],
    }
    groups[hostIndex] = { ...shelter, food: Math.min(foodCapacity(shelter), host.food + guest.food) }
    groups[index] = { ...guest, population: 0, food: 0, nextCellId: null, route: [], boats: false, progress: 0,
      goal: 'Жить с соседями', reason: 'Уцелевшие жители присоединились к общине, давшей им убежище.',
      society: { ...guest.society, mergedInto: host.tribeId },
      development: { ...guest.development, materials: 0, cargo: undefined, populationRemainder: 0 },
    }
    log.record({ kind: 'merge', participants: [guest.tribeId, host.tribeId], cellId: guest.cellId,
      homes: [guest.home, host.home],
      title: 'Общины объединились', reason: 'Переселенцы получили убежище и принесли знания и опыт в новое поселение.' },
    ['retreat', 'migration', 'trade'])
  }
}

export function evolve(
  groups: readonly Settlement[], links: readonly Connection[], rngState: number,
  map: WorldMap, weather: ClimateView, tick: number, nextWater: number, log: Chronicle,
): { communities: readonly Settlement[]; links: readonly Connection[]; rngState: number } {
  const forecast = nextWater > map.seaLevel ? { ...map, seaLevel: nextWater } : map
  const random = () => {
    rngState = (Math.imul(rngState, 1664525) + 1013904223) >>> 0
    return rngState / 2 ** 32
  }
  const communities = groups.map(group => foundSociety(group, map, weather))
  receiveRefugees(communities, map, log)
  for (const [index, group] of communities.entries()) {
    const current = live(group, map, forecast, weather, tick, random, log)
    communities[index] = build(learn(current, map, tick, tick >= 6000 && (tick + group.foragePhase) % 24 === 0
      && nearCoast(map, current), log), map, tick, log)
  }
  receiveRefugees(communities, map, log)
  return { communities, links: connect(communities, links, map, forecast, tick, log), rngState }
}
