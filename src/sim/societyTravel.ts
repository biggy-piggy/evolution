import type { WorldMap } from '../world/types'
import type { Chronicle } from './events'
import { conditions, foodCapacity, foragingYield, harvestFactor, rations, sustain, travelRationFactor } from './population'
import type { DevelopedSettlement } from './population'
import type { ClimateView } from './protocol'
import { isBlocked, isDry, route } from './route'
import { course, redirect, walk } from './settlements'

export function nearby(map: WorldMap, origin: number, steps: number, passable: (id: number) => boolean): Map<number, number> {
  const previous = new Map<number, number>([[origin, origin]])
  let frontier = [origin]
  for (let distance = 0; distance < steps && frontier.length; distance++) {
    const nextFrontier: number[] = []
    for (const id of frontier) for (const next of map.cells[id].neighbors) {
      if (previous.has(next) || !passable(next)) continue
      previous.set(next, id)
      nextFrontier.push(next)
    }
    frontier = nextFrontier
  }
  return previous
}

export function pathTo(previous: ReadonlyMap<number, number>, end: number): number[] {
  const path = [end]
  for (let at = end; previous.get(at) !== at;) {
    at = previous.get(at)!
    path.push(at)
  }
  return path.reverse()
}

function saferGround(group: DevelopedSettlement, map: WorldMap, weather: ClimateView, high: number, emergency: boolean) {
  const { cellId } = group
  const walkable = nearby(map, cellId, emergency ? 10 : 14, id => isDry(map, id) && !isBlocked(map, id))
  let estimate = -Infinity
  let best: number[] | undefined
  for (const id of walkable.keys()) {
    if (map.cells[id].height <= high || isBlocked(map, id)) continue
    const local = conditions(map, id, weather)
    const path = pathTo(walkable, id)
    const score = local.food + (local.freshWater ? 0.3 : 0) - local.snow * 0.55
      - (path.length - 1) * (emergency ? 0.24 : 0.055)
    if (score <= estimate) continue
    best = path
    estimate = score
  }
  return best
}

function protect(group: DevelopedSettlement, map: WorldMap, weather: ClimateView, high: number, log: Chronicle): DevelopedSettlement {
  const destination = group.route.at(-1)
  if (group.boats || group.reversing) return group
  const threatened = map.cells[group.cellId].height <= high || group.route.some(id => map.cells[id].height <= high)
  if (!threatened) return group
  const forecast = high === map.seaLevel ? map : { ...map, seaLevel: high }
  const replacement = destination === undefined ? null : route(forecast, group.cellId, destination, false)
  if (replacement) return redirect(group, replacement)
  const shelter = saferGround(group, map, weather, high, true)
  const water = !shelter && group.society.skills.includes('boats') ? nearby(map, group.cellId, 12, id => !isBlocked(map, id)) : undefined
  const evacuation = water && [...water.keys()].find(id => map.cells[id].height > high)
  const reason = shelter ? 'Вода закрывает путь. Люди отступают к сухому укрытию.'
    : evacuation !== undefined ? 'Лодки доставят жителей выше линии будущего паводка.' : 'Поблизости нет доступного сухого убежища.'
  if (group.task !== 'refuge' || group.reason !== reason) log.record({
    kind: 'retreat', participants: [group.tribeId], cellId: group.cellId, title: 'Отступление перед водой', reason,
  })
  const refuge = { ...group, task: 'refuge' as const, goal: 'Найти безопасное место', reason, mood: 'Тревога' }
  if (shelter) return redirect(refuge, shelter)
  if (water && evacuation !== undefined) return course(refuge, pathTo(water, evacuation), true)
  return group.task === 'refuge' && group.nextCellId === null ? group : redirect(refuge, [group.cellId])
}

function avoidHazard(group: DevelopedSettlement, map: WorldMap, forecast: WorldMap, weather: ClimateView, log: Chronicle): DevelopedSettlement {
  const end = group.route.at(-1)
  const replacement = end === undefined || end === group.cellId ? null : route(forecast, group.cellId, end, group.boats)
  if (replacement) return redirect(group, replacement)
  const shelter = saferGround(group, map, weather, forecast.seaLevel, true)
  const reason = 'Опасность закрыла дорогу. Люди ищут безопасное укрытие.'
  if (group.task !== 'refuge' || group.reason !== reason) log.record({
    kind: 'retreat', participants: [group.tribeId], cellId: group.cellId, title: 'Отступление перед опасностью', reason,
  })
  return redirect({ ...group, task: 'refuge', goal: 'Найти безопасное место', reason, mood: 'Тревога' }, shelter ?? [group.cellId])
}

const floodCaution = 0.003

const footTicks = (group: DevelopedSettlement) => group.society.skills.includes('tools') ? 21 : 31

function groundForFood(group: DevelopedSettlement, map: WorldMap, weather: ClimateView, high: number, random: () => number) {
  const home = map.cells[group.home]
  const need = Math.max(0.001, group.population * rations * 1.15 * travelRationFactor)
  const improved = group.society.buildings.includes('field') || group.society.buildings.includes('pasture')
  const recovering = (!improved && home.food < 0.52) || group.food < group.population * 0.9
  const budget = Math.floor((group.food - need) / (need * footTicks(group)))
  const range = Math.max(1, Math.min(recovering ? 30 : 4, budget))
  const paths = nearby(map, group.cellId, range, id => map.cells[id].height > high && !isBlocked(map, id))
  let best: { path: number[]; score: number } | undefined
  for (const id of paths.keys()) {
    if (id === group.cellId || (group.task === 'field' && id === group.home)) continue
    const cell = map.cells[id]
    const yieldAtSite = foragingYield(conditions(map, id, weather), cell.neighbors.some(next => !isDry(map, next)))
    if (yieldAtSite * harvestFactor <= 1.05) continue
    const path = pathTo(paths, id)
    const steps = path.length - 1
    const journey = steps * footTicks(group)
    const foodToGather = Math.max(2, group.population * 1.35 - group.food) + 2 * journey * need
    const gain = group.population * rations * (yieldAtSite * harvestFactor - 1)
    const weakSite = recovering && cell.food < 0.47 ? 165 : 0
    const score = -(2 * journey + Math.max(42, foodToGather / gain) + weakSite) + random() * 0.002
    if (!best || score > best.score) best = { path, score }
  }
  return best?.path
}

function settle(group: DevelopedSettlement, tick: number, log: Chronicle): DevelopedSettlement {
  const reason = 'Запасы и доступ к безопасной земле позволили основать новое поселение.'
  log.record({ kind: 'resettled', participants: [group.tribeId], cellId: group.cellId, title: 'Новый дом', reason }, ['retreat', 'migration'])
  return { ...group, home: group.cellId, task: 'camp', goal: 'Обустроить новый дом', reason, mood: 'Надежда',
    society: { ...group.society, home: group.cellId, buildings: ['camp'], port: undefined, waterworks: undefined, trips: 0 },
    development: { ...group.development, forageAt: tick + 140 } }
}

export function live(
  previous: DevelopedSettlement, map: WorldMap, shelterMap: WorldMap, weather: ClimateView,
  tick: number, random: () => number, log: Chronicle,
): DevelopedSettlement {
  if (previous.population === 0) return previous
  const high = shelterMap.seaLevel
  const blocked = previous.route.some(id => map.cells[id].height <= high)
  const inDanger = map.cells[previous.cellId].height <= high
  const alreadyEvacuating = previous.task === 'refuge' && previous.nextCellId !== null
  // A stranded group can retry when water moves. A group already leaving keeps its plan.
  const retry = previous.task !== 'refuge' || tick % 31 === 0
  const activeMood = (previous.memory?.moodUntil ?? 0) > tick ? previous.mood : undefined
  const anxious = activeMood === 'Тревога' && !previous.boats && previous.task !== 'refuge'
    && high > map.seaLevel && map.cells[previous.cellId].height <= high + floodCaution
  const hazardous = previous.route.some(id => isBlocked(map, id))
    || (!previous.reversing && previous.nextCellId !== null && isBlocked(map, previous.nextCellId))
    || (previous.nextCellId === null && retry && isBlocked(map, previous.cellId))
  const planned = hazardous ? avoidHazard(previous, map, shelterMap, weather, log)
    : blocked || anxious || (inDanger && !alreadyEvacuating && retry)
      ? protect(previous, map, weather, anxious ? high + floodCaution : high, log) : previous
  const arrived = walk(planned, map, { footTicks: footTicks(previous), floodRetreat: true })
  const group = sustain(arrived, map, weather, tick, log)
  if (group.population === 0 || group.nextCellId !== null) return group
  const { development, society } = group
  const local = society.local
  const dry = isDry(map, group.cellId)
  const homeDry = map.cells[group.home].height > high
  if (group.task === 'detour' && dry) return previous.nextCellId === null ? settle({ ...group, boats: false }, tick, log) : group
  if (group.task === 'refuge') {
    if (!dry || map.cells[group.cellId].height <= high || isBlocked(map, group.cellId)) return group
    if (isBlocked(map, group.home)) return group
    if (!homeDry && group.cellId !== group.home) {
      return previous.nextCellId === null ? settle({ ...group, boats: false }, tick, log) : group
    }
    if (group.cellId !== group.home) {
      if (activeMood === 'Тревога' && high > map.seaLevel && map.cells[group.home].height <= high + floodCaution) return group
      if (activeMood !== 'Надежда' && tick % 31 !== 0) return group
      const path = route(shelterMap, group.cellId, group.home, false)
      if (path) return course({ ...group, task: 'returnFromField', goal: 'Вернуться домой' }, path)
      return group
    }
    return { ...group, task: 'camp', boats: false, development: { ...development, forageAt: tick + 55 } }
  }
  if (group.task === 'forage') {
    return { ...group, task: 'field', goal: 'Собрать провизию', reason: 'Люди пополняют запас в доступных угодьях.',
      development: { ...development, fieldUntil: tick + 42 } }
  }
  if (group.task === 'field') {
    if (tick < (development.fieldUntil ?? tick)) return group
    const fishing = map.cells[group.cellId].neighbors.some(next => !isDry(map, next))
    const productive = foragingYield(local, fishing) * harvestFactor > 1.05
    if (group.food < (group.forageReturnReserve ?? 0) && productive) return group
    if (tick % 17 !== 0) return group
    const path = route(shelterMap, group.cellId, group.home, false)
    const homewardCost = path ? (path.length - 1) * footTicks(group) * group.population * rations : Infinity
    if (group.food < homewardCost + group.population * 0.65 && !productive) {
      const recovery = groundForFood(group, map, weather, high, random)
      if (recovery) return course({ ...group, task: 'forage', goal: 'Найти более богатые угодья',
        reason: 'Погода ухудшила сбор. Община ищет провизию на доступных соседних угодьях.' }, recovery)
    }
    if (path && group.food > homewardCost) return course({ ...group, task: 'returnFromField', goal: 'Отнести припасы домой' }, path)
    if (!path) return { ...group, task: 'refuge', goal: 'Переждать у угодий', reason: 'Паводок закрыл дорогу домой.', mood: 'Тревога' }
    return group
  }
  if (group.task === 'returnFromField') {
    const good = group.food > (group.forageDepartureFood ?? 0)
    return { ...group, task: 'camp', mood: good ? 'Спокойствие' : 'Тревога', goal: 'Пополнить запасы дома',
      reason: good ? 'Угодья дали достаточно пищи на дорогу и запас.' : 'Сбор не покрыл расход припасов за дорогу.',
      development: { ...development, forageAt: tick + (good && map.cells[group.home].food >= 0.5 ? 195 : 52) } }
  }
  if (tick < development.forageAt || !dry || isBlocked(map, group.cellId) || (activeMood === 'Скорбь' && group.food >= group.population * 0.55)) return group
  if ((local.snow > 0.85 && local.temperature < -18 && group.food < group.population * 0.42)
    || (!local.freshWater && group.food < group.population * 0.27)) {
    const path = saferGround(group, map, weather, high, false)
    if (path && path.length > 1) {
      const reason = 'Холод или недостаток воды вынуждает искать новый дом в более пригодной местности.'
      log.record({ kind: 'migration', participants: [group.tribeId], cellId: group.cellId, title: 'Переселение', reason }, ['retreat', 'loss'])
      return course({ ...group, task: 'detour', goal: 'Переселиться', reason, mood: 'Тревога' }, path)
    }
  }
  const path = groundForFood(group, map, weather, high, random)
  if (path) return course({ ...group, task: 'forage', goal: 'Идти за провизией',
    reason: 'За пределами стоянки есть угодья, где можно пополнить запас.',
    forageDepartureFood: group.food,
    forageReturnReserve: Math.min(foodCapacity(group) * 0.92, Math.max(group.population * 1.35, group.food + 1.5)
      + (path.length - 1) * footTicks(group) * group.population * rations * travelRationFactor * 1.2),
  }, path)
  return { ...group, goal: 'Искать провизию', mood: 'Тревога', reason: 'Рядом нет доступных угодий для выхода за припасами.',
    development: { ...development, forageAt: tick + 90 } }
}
