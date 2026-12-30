import type { WorldMap } from '../world/types'
import { weatherAt } from './climate'
import type { Chronicle } from './events'
import type { ClimateView, Skill, Society } from './protocol'
import { isDry } from './route'
import type { Cargo, CargoKey } from './societyTrade'
import type { Settlement } from './settlements'

export interface Development {
  readonly materials: number
  readonly populationRemainder: number
  readonly experience: Readonly<Partial<Record<Skill, number>>>
  readonly forageAt: number
  /** Stable counterparty for towns of the same people, even through relocation. */
  readonly tradeKey?: CargoKey
  readonly cargo?: Readonly<Partial<Record<CargoKey, Cargo>>>
  readonly fieldUntil?: number
}

export type DevelopedSettlement = Settlement & { society: Society; development: Development }
export const unit = (value: number) => Math.max(0, Math.min(1, value))
export const rations = 0.0008
export const travelRationFactor = 0.62
export const harvestFactor = 3.25

export function conditions(map: WorldMap, id: number, weather: ClimateView): Society['local'] {
  const { biome, freshWater, food } = map.cells[id]
  return { ...weatherAt(map, id, weather), biome, freshWater, food }
}

export function foundSociety(group: Settlement, map: WorldMap, weather: ClimateView): DevelopedSettlement {
  if (group.society && group.development) return group as DevelopedSettlement
  return {
    ...group,
    society: {
      home: group.home, ancestry: [group.tribeId], skills: [], buildings: ['camp'], trips: 0,
      adaptation: 0.12, endurance: 0.4, generation: 1, local: conditions(map, group.cellId, weather),
    },
    development: { materials: group.stone, populationRemainder: 0, experience: {}, forageAt: 220 + group.foragePhase },
  }
}

export function foodCapacity(group: DevelopedSettlement): number {
  return Math.max(100, group.population * (group.society.buildings.includes('granary') ? 4 : 2.8))
}

export function foragingYield(local: Society['local'], fishing: boolean): number {
  return local.food * (0.93 + 0.15 * local.rain) * (1 - 0.36 * local.snow) + (fishing ? 0.23 : 0)
}

export function sustain(group: DevelopedSettlement, map: WorldMap, weather: ClimateView, tick: number, log: Chronicle): DevelopedSettlement {
  const { population, society, development, cellId } = group
  const local = conditions(map, cellId, weather)
  const anchored = group.nextCellId === null && isDry(map, cellId)
  const working = anchored && group.task === 'field'
  const atHome = anchored && cellId === group.home
  const sheltered = (atHome && society.skills.includes('shelter')) || group.task === 'refuge'
  const cold = unit((7 - local.temperature) / 30 + local.snow * 0.52)
  const drought = local.freshWater ? 0 : unit((0.55 - local.rain) * 1.4)
  const exposure = cold * (society.skills.includes('fire') ? 0.32 : 1) * (sheltered ? 0.48 : 1)
  const need = population * rations * (1 + exposure * 0.25 + drought * 0.13)
  const moving = group.nextCellId !== null && !group.boats && isDry(map, cellId)
  // Gather and ration provisions en route. Snow and bare ground limit this source.
  const trailFood = moving ? need * (1 - travelRationFactor) * unit(local.food * 4) : 0
  const coast = map.cells[cellId].neighbors.some(next => !isDry(map, next))
  const yieldAtSite = foragingYield(local, coast && (working || society.skills.includes('boats')))
  const cultivation = (society.buildings.includes('field') ? 0.78 * (local.freshWater ? 1 : local.rain) * (1 - 0.85 * local.snow) : 0)
    + (society.buildings.includes('pasture') ? 0.49 * (1 - local.snow * 0.5) : 0)
  const source = society.waterworks?.source
  const irrigation = atHome && society.buildings.includes('canal') && source !== undefined
    && map.cells[source].river && isDry(map, source) ? 0.21 * (1 - local.snow * 0.5) : 0
  const supply = working ? need * (harvestFactor * yieldAtSite + (atHome ? cultivation + irrigation : 0))
    : anchored ? need * (1.56 * yieldAtSite + (atHome ? cultivation + irrigation : 0)) : trailFood
  const capacity = foodCapacity(group)
  const net = supply - need
  const food = Math.max(0, Math.min(capacity, group.food + (net > 0 && !working && group.food > capacity * 0.74 ? 0 : net)))
  const reserves = unit(food / (Math.max(1, population) * 1.05))
  const hardship = (food <= 0 ? 1 : 0) + exposure * 0.62 + drought * 0.42 + (!group.boats && !isDry(map, cellId) ? 1 : 0)
  const adaptation = unit(society.adaptation + (0.000026 + 0.000045 * unit(hardship)) * (1 - society.adaptation))
  const stamina = unit(0.25 + reserves * 0.43 + adaptation * 0.29 - exposure * 0.3 - drought * 0.14)
  const carrying = 36 + 32 * yieldAtSite + cultivation * 84 + (society.trips > 0 ? 18 : 0)
  const growth = (food > population * 0.75 && atHome ? Math.max(0, 1 - population / carrying) * 0.00031 : 0)
    - (food <= 0 ? 0.012 : 0) - (hardship >= 0.9 ? 0.0014 : 0)
    - (exposure >= 0.85 && drought >= 0.6 ? 0.00022 : 0)
  // Even a single remaining resident is exposed to hunger and dangerous winter conditions.
  const changed = development.populationRemainder + population * growth - (exposure >= 0.8 && local.food === 0 ? 0.012 : 0)
  const change = Math.trunc(changed)
  const remaining = Math.max(0, population + change)
  const participants = [group.tribeId]
  if (change < 0) log.record({ kind: 'loss', participants, cellId, title: 'Потери в общине',
    reason: food <= 0 ? 'Провизия закончилась. Голод унёс жизни.' : 'Общине не удалось полностью защититься от непогоды.' }, ['retreat', 'migration'])
  if (remaining === 0) log.record({ kind: 'extinction', participants, cellId, title: 'Стоянка опустела',
    reason: 'Голод и суровые условия унесли последних жителей.' }, ['loss'])

  const materials = anchored
    ? Math.min(160, development.materials + (0.009 + yieldAtSite * 0.009) * Math.min(2, population / 30))
    : development.materials
  const next = {
    ...group, food, population: remaining,
    society: { ...society, local, adaptation, endurance: stamina, generation: 1 + Math.floor(tick / 450) },
    development: { ...development, populationRemainder: changed - change, materials },
  }
  if (remaining === 0) return { ...next, route: [], nextCellId: null, progress: 0, boats: false,
    mood: 'Скорбь', goal: 'Память об общине', reason: 'Последние жители погибли.' }
  if (change < 0) return { ...next, mood: 'Скорбь', reason: 'Община оплакивает тех, кого не удалось спасти.' }
  if (food < population * 0.5 && group.mood === 'Спокойствие') return { ...next, mood: 'Тревога', reason: 'Община расходует последние запасы пищи.' }
  return next
}
