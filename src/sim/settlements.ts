import { tribes } from '../world/types'
import type { Cell, TribeId, WorldMap } from '../world/types'
import type { Chronicle } from './events'
import type { Community } from './protocol'
import type { Development } from './population'
import { isDry, route, waterRoute } from './route'
import { offersShelter, trustBetween } from './society'

const walkTicks = 31
export const shoreForecastTicks = walkTicks + Math.ceil(walkTicks / 2)

const balance = {
  population: 30,
  initialFood: 42,
  maxFood: 100,
  rations: 0.0008,
  searchReserve: 0.6,
  homeReserve: 0.7,
  exchangeFood: 24,
  boatSupplies: 4,
  reliefRations: 8,
  boatTicks: 12,
  decisionTicks: 10,
  groundQualityBands: 10,
  forageInterval: 400,
  forageStagger: 43,
  harvestTicks: 80,
  harvestYield: 2.4,
  incomeTolerance: 1e-6,
  trailLimit: 96,
  maxTradeDetour: 1.4,
}

export function canBridge(ports: number, tradeTrips: number, engineering: boolean): boolean {
  return ports >= 2 && tradeTrips >= 3 && engineering
}

export interface SettlementOptions {
  food?: number
  yieldFactor?: number
  stone?: number
  port?: number
}

type Task = 'camp' | 'forage' | 'field' | 'returnFromField' | 'settled' | 'seek' | 'visit' | 'home' | 'return'
  | 'detour' | 'refuge' | 'launch' | 'outbound' | 'inbound' | 'aboard'

export interface Settlement extends Community {
  readonly development?: Development
  readonly task: Task
  readonly home: number
  readonly yieldFactor: number
  readonly port?: number
  readonly foragePhase: number
  readonly harvestUntil?: number
  readonly forageDepartureFood?: number
  readonly forageRetry?: number
  readonly forageReturnReserve?: number
  readonly reversing?: boolean
  readonly stone: number
  readonly trust: readonly TribeId[]
  readonly partner?: TribeId
}

export function establish(map: WorldMap, options: Partial<Record<TribeId, SettlementOptions>>): Settlement[] {
  return map.starts.map(({ tribeId, cellId }, index) => ({
    tribeId, cellId, nextCellId: null, progress: 0, trail: [cellId], route: [], boats: false,
    population: balance.population, food: options[tribeId]?.food ?? balance.initialFood,
    mood: 'Спокойствие', goal: 'Обустроить стоянку', reason: 'Рядом с лагерем есть вода и пища.',
    task: 'camp', home: cellId, yieldFactor: options[tribeId]?.yieldFactor ?? 1, port: options[tribeId]?.port,
    stone: options[tribeId]?.stone ?? 0, trust: [], foragePhase: index * balance.forageStagger,
  }))
}

function describe(group: Settlement, task: Task, goal: string, reason: string, mood = group.mood): Settlement {
  return { ...group, task, goal, reason, mood }
}

export function course<T extends Settlement>(group: T, path: readonly number[], boats = false): T {
  const remaining = path.slice(1)
  return { ...group, route: remaining, nextCellId: remaining[0] ?? null, progress: 0, reversing: false, boats }
}

export function redirect<T extends Settlement>(group: T, path: readonly number[]): T {
  const planned = course(group, path, group.boats)
  if (group.nextCellId === null || group.progress === 0) return planned
  if (group.nextCellId === planned.nextCellId) return { ...planned, progress: group.progress }

  // Keep the current edge until the caravan has walked back to its last cell.
  return { ...planned, nextCellId: group.nextCellId, progress: group.progress, reversing: true }
}

function travel(group: Settlement, map: WorldMap): Settlement {
  const at = map.cells[group.cellId]
  const atHome = group.cellId === group.home
  const working = group.nextCellId === null
  const need = group.population * balance.rations
  const harvest = group.task === 'field' || group.task === 'forage' ? balance.harvestYield : 1.4
  const supply = working && isDry(map, group.cellId) ? need * at.food * harvest * (atHome ? group.yieldFactor : 1) : 0
  const food = Math.max(0, Math.min(balance.maxFood, group.food + supply - need))
  return walk({ ...group, food }, map)
}

export function walk<T extends Settlement>(
  group: T, map: WorldMap, { footTicks = walkTicks, floodRetreat = false } = {},
): T {
  const next = group.nextCellId
  if (next === null || (!group.boats && !isDry(map, next) && !(floodRetreat && group.reversing))) return group

  const duration = group.boats ? balance.boatTicks : footTicks
  const phase = Math.round(group.progress * duration)
  if (group.reversing) {
    return phase > 1
      ? { ...group, progress: (phase - 1) / duration }
      : { ...group, progress: 0, reversing: false, nextCellId: group.route[0] ?? null }
  }
  const elapsed = phase + 1
  if (elapsed < duration) return { ...group, progress: elapsed / duration }

  const remaining = group.route.slice(1)
  return {
    ...group, cellId: next, nextCellId: remaining[0] ?? null, progress: 0,
    route: remaining, trail: [...group.trail.slice(1 - balance.trailLimit), next],
  }
}

function groundQuality(cell: Cell): number {
  return cell.food + (cell.freshWater ? cell.moisture : 0)
}

function nextRandom(state: number): number {
  return (Math.imul(state, 1664525) + 1013904223) >>> 0
}

function localGround(group: Settlement, map: WorldMap, random: () => number): number[] {
  const neighbors = map.cells[group.cellId].neighbors.filter(id => isDry(map, id) && map.cells[id].food > 0)
  if (neighbors.length === 0) return [group.cellId]
  const quality = (id: number) => Math.round(groundQuality(map.cells[id]) * balance.groundQualityBands)
  const best = Math.max(...neighbors.map(quality))
  const equal = neighbors.filter(id => quality(id) === best)
  return [group.cellId, equal.length === 1 ? equal[0] : equal[Math.floor(random() * equal.length)]]
}

function recoveryGround(group: Settlement, map: WorldMap) {
  const need = group.population * balance.rations
  const roadRations = walkTicks * need
  const range = Math.floor((group.food - need) / roadRations)
  const origin = group.cellId
  const previous = new Map<number, number>([[origin, origin]])
  const queue = [{ id: origin, distance: 0 }]
  let best: { id: number; duration: number; reserve: number } | undefined

  for (const { id, distance } of queue) {
    const cell = map.cells[id]
    const road = distance * roadRations
    const reserve = group.population + road
    const effort = need * (cell.food * balance.harvestYield - 1)
    if (distance > 0 && cell.freshWater && effort > 0
      && cell.food > map.cells[origin].food && reserve <= balance.maxFood) {
      // Account for rations on both legs, plus the time needed to gather
      // enough to leave the field and still bring a reserve home.
      const duration = 2 * distance * walkTicks
        + Math.max(balance.harvestTicks, Math.ceil((reserve - (group.food - road)) / effort))
      if (!best || duration < best.duration) best = { id, duration, reserve }
    }
    if (distance >= range) continue
    for (const next of cell.neighbors) {
      if (previous.has(next) || !isDry(map, next)) continue
      previous.set(next, id)
      queue.push({ id: next, distance: distance + 1 })
    }
  }

  if (!best) return undefined
  const path = [best.id]
  for (let id = best.id; id !== origin;) {
    id = previous.get(id)!
    path.push(id)
  }
  return { path: path.reverse(), reserve: best.reserve }
}

function forage(group: Settlement, map: WorldMap, tick: number, random: () => number): Settlement {
  const shortOnFood = group.food < balance.searchReserve * group.population
  const recovery = shortOnFood ? recoveryGround(group, map) : undefined
  const path = shortOnFood ? recovery?.path : localGround(group, map, random)
  if (!path || path.length < 2) {
    return describe({ ...group, forageRetry: tick + balance.forageInterval },
      'camp', 'Искать провизию', 'Рядом нет доступных угодий, где сбор покрыл бы расход на дорогу.', 'Тревога')
  }

  const reason = recovery
    ? 'У дома мало пищи. Общине нужны более богатые угодья и запас на обратный путь.'
    : 'Ищем рядом воду и больше пищи.'
  return course(describe({
    ...group, forageDepartureFood: group.food, forageRetry: undefined, forageReturnReserve: recovery?.reserve,
  }, 'forage', 'Найти лучшие угодья', reason, recovery ? 'Тревога' : group.mood), path)
}

function availableHosts(guest: Settlement, groups: readonly Settlement[], map: WorldMap, exclude?: TribeId) {
  const origin = map.cells[guest.cellId].direction
  return groups
    .filter(host => host.tribeId !== guest.tribeId && host.tribeId !== exclude && host.home !== guest.home)
    .map(host => {
      const site = map.cells[host.home]
      const distance = Math.hypot(...site.direction.map((coordinate, axis) => coordinate - origin[axis]))
      return { host, score: groundQuality(site) * host.yieldFactor - distance * 0.15 }
    })
    .sort((a, b) => b.score - a.score)
    .map(({ host }) => host)
}

function tradeRoute(map: WorldMap, from: number, to: number): number[] | null {
  const path = route(map, from, to, false)
  const direct = route(map, from, to, true)
  return path && direct && path.length - 1 <= (direct.length - 1) * balance.maxTradeDetour ? path : null
}

function startVisit(group: Settlement, host: Settlement, map: WorldMap): Settlement {
  const name = tribes[host.tribeId].name
  const path = tradeRoute(map, group.cellId, host.home)
  const guest = { ...group, partner: host.tribeId }
  return path
    ? course(describe(guest, 'visit', `Идти к ${name}`, 'В соседней долине есть вода и пища.', 'Надежда'), path)
    : describe(guest, 'seek', `Найти путь к ${name}`, 'Запасов мало. Вода пока закрывает дорогу.', 'Тревога')
}

function meet(group: Settlement, host: Settlement, groups: Settlement[], map: WorldMap, log: Chronicle): Settlement {
  const participants = [group.tribeId, host.tribeId]
  if (host.cellId === group.cellId && group.stone > 0 && host.food - balance.exchangeFood >= host.population * balance.homeReserve) {
    log.record({
      kind: 'exchange', participants, homes: [group.home, host.home], cellId: group.cellId, title: 'Рыба за камень',
      reason: `${tribes[host.tribeId].name} сохранили собственный запас и обменяли рыбу на наконечники.`,
    }, ['drought', 'crossing'])
    groups[groups.indexOf(host)] = { ...host, food: host.food - balance.exchangeFood, trust: [...host.trust, group.tribeId] }
    const home = route(map, group.cellId, group.home, false)
    const trader = {
      ...group, food: group.food + balance.exchangeFood, stone: group.stone - 1, trust: [...group.trust, host.tribeId],
    }
    const returning = describe(trader, 'home', 'Вернуться за наконечниками', 'Обмен дал пищу. Для следующего обмена нужно собрать камень.', 'Воодушевление')
    return home ? course(returning, home) : returning
  }

  log.record({
    kind: 'refusal', participants, homes: [group.home, host.home], cellId: group.cellId, title: 'Запас на свои нужды',
    reason: `${tribes[host.tribeId].name} берегут пищу для собственной общины.`,
  }, ['drought', 'crossing'])
  for (const alternate of availableHosts(group, groups, map, host.tribeId)) {
    const path = route(map, group.cellId, alternate.home, false)
    if (!path) continue
    const name = tribes[alternate.tribeId].name
    const reason = `После отказа община идёт к ${name} за водой и пищей. Дорога ещё открыта.`
    log.record({
      kind: 'detour', participants: [group.tribeId, alternate.tribeId], cellId: group.cellId,
      title: `Путь к ${name}`, reason,
    }, ['refusal'])
    return course(describe({ ...group, partner: alternate.tribeId }, 'detour', `Идти к ${name}`, reason, 'Надежда'), path)
  }
  return describe(group, 'settled', 'Найти пищу на берегу', 'Доступного пути к другой стоянке нет.', 'Тревога')
}

function protectFromWater(group: Settlement, map: WorldMap, forecast: WorldMap, highWater: number, log: Chronicle): Settlement {
  const safeShore = (id: number) => map.cells[id].height > highWater
    && map.cells[id].neighbors.some(next => map.cells[next].height <= highWater)
  const ground = group.cellId
  if (!isDry(map, ground)) {
    return course(describe(group, 'refuge', 'Ждать лодки', 'Вода окружила общину.', 'Тревога'), [ground])
  }

  const destination = group.route.at(-1)
  if (destination !== undefined) {
    const trading = group.task === 'visit' || group.task === 'return' || group.task === 'home'
    const replacement = trading ? tradeRoute(forecast, ground, destination) : route(forecast, ground, destination, false)
    if (replacement) return redirect(group, replacement)
  }

  // Retreat to the last landing on our side of the blocked crossing. Search
  // the planned route too if the group had not reached the shore yet.
  let shelter = [ground]
  let distance = Infinity
  for (const id of new Set([...group.trail].reverse().concat(group.route))) {
    if (!safeShore(id)) continue
    const path = route(map, ground, id, false)
    if (!path) continue
    const length = path.length - 1
      + (path[1] === group.nextCellId ? -group.progress : group.progress)
    if (length < distance) {
      distance = length
      shelter = path
    }
  }

  const name = tribes[group.tribeId].name
  const reason = group.route.every(id => isDry(map, id))
    ? `Уровень воды скоро поднимется. ${name} поворачивают к сухому берегу, пока тропа открыта.`
    : `Вода перерезала пеший путь. ${name} возвращаются к сухому берегу.`
  log.record({
    kind: 'retreat', participants: [group.tribeId], cellId: ground, title: `${name} отступают`, reason,
  }, ['crossing'])
  return redirect(describe(group, 'refuge', 'Укрыться на берегу', reason, 'Тревога'), shelter)
}

function prepareRescue(guest: Settlement, host: Settlement, groups: Settlement[], map: WorldMap): void {
  const supplies = balance.boatSupplies + balance.reliefRations
  const surplus = host.food - host.population * balance.homeReserve
  const hospitality = host.memory?.beliefs.some(belief => belief.hospitality) ?? false
  if (surplus < supplies || !offersShelter(surplus, trustBetween(host, guest), hospitality) || host.port === undefined
    || (host.task !== 'camp' && host.task !== 'settled')) return
  const path = route(map, host.cellId, host.port, false)
  if (!path) return
  const captain = { ...host, partner: guest.tribeId, food: host.food - supplies }
  groups[groups.indexOf(host)] = course(describe(
    captain, 'launch', 'Подготовить лодки', 'Рыбаки собираются помочь соседям.', 'Тревога',
  ), path)
}

function launch(host: Settlement, guest: Settlement, map: WorldMap, log: Chronicle): Settlement {
  const path = waterRoute(map, host.cellId, guest.cellId)
  if (!path || guest.task !== 'refuge' || guest.nextCellId !== null) return host

  const reason = 'Рыбаки зажигают огни у причала и отправляют лодки за соседями.'
  log.record({
    kind: 'lights', participants: [host.tribeId, guest.tribeId], cellId: host.cellId,
    title: 'Огни на берегу', reason,
  }, ['exchange', 'flood', 'retreat'])
  return course(describe(host, 'outbound', 'Доплыть до соседей', reason, 'Надежда'), path, true)
}

function embark(host: Settlement, guest: Settlement, groups: Settlement[], map: WorldMap): Settlement {
  if (host.cellId !== guest.cellId || host.port === undefined) return host
  const path = waterRoute(map, host.cellId, host.port)
  if (!path) return host

  groups[groups.indexOf(guest)] = describe(guest, 'aboard', 'Уйти с затопленного берега', 'Лодки соседей забрали общину.', 'Надежда')
  return course(describe(host, 'inbound', 'Вернуться на огни', 'Все соседи на борту.', 'Надежда'), path, true)
}

function finishRescue(host: Settlement, guest: Settlement, groups: Settlement[], log: Chronicle): Settlement {
  const reason = 'Лодки доставили общину к огням на сухом берегу. Рыбаки пришли на помощь после обмена.'
  log.record({
    kind: 'rescue', participants: [guest.tribeId, host.tribeId], cellId: host.cellId,
    homes: [guest.home, host.home],
    title: 'Спасение на воде', reason,
  }, ['exchange', 'flood', 'retreat', 'lights'])
  const rescued = { ...guest, boats: false, food: Math.min(balance.maxFood, guest.food + balance.reliefRations) }
  groups[groups.indexOf(guest)] = describe(rescued, 'settled', 'Обустроиться после спасения', reason, 'Надежда')
  return describe({ ...host, boats: false }, 'settled', 'Принять спасённых', reason, 'Воодушевление')
}

function rescueStatus(group: Settlement, groups: readonly Settlement[], flooded: boolean): Settlement {
  const name = tribes[group.tribeId].name
  if (group.task === 'refuge' && group.nextCellId === null) {
    if (!flooded) {
      return describe(group, 'refuge', 'Переждать на берегу', `${name} вернулись на сухой берег. Вода скоро поднимется.`)
    }
    const captain = groups.find(other => other.tribeId === group.partner && other.partner === group.tribeId)
    if (captain?.task === 'launch' || captain?.task === 'outbound') {
      return describe(group, 'refuge', 'Ждать лодки', `Вода затопила перешеек. ${name} ждут лодки на сухом берегу.`)
    }
    return describe(group, 'refuge', 'Переждать на берегу', `Вода затопила перешеек. ${name} остаются на сухом берегу.`)
  }
  if (group.task !== 'launch') return group
  if (!flooded) {
    const preparation = group.nextCellId === null ? 'готовят лодки у причала' : 'идут к причалу'
    return describe(group, 'launch', 'Подготовить лодки', `Вода скоро поднимется. ${name} ${preparation}, чтобы помочь соседям.`)
  }
  if (group.nextCellId !== null) {
    return describe(group, 'launch', 'Идти к причалу', `Перешеек под водой. ${name} идут к причалу за лодками.`)
  }
  return describe(group, 'launch', 'Спустить лодки', `Перешеек под водой. ${name} готовят лодки у причала.`)
}

export function moveSettlements(
  previous: readonly Settlement[], map: WorldMap, tick: number, rngState: number,
  water: { next: number; high: number; flooded: boolean | undefined }, log: Chronicle,
): { communities: Settlement[]; rngState: number } {
  const random = () => {
    rngState = nextRandom(rngState)
    return rngState / 2 ** 32
  }
  const forecast = water.next === map.seaLevel ? map : { ...map, seaLevel: water.next }
  const groups = previous.map(group => {
    if (group.task === 'aboard') return group
    const threatened = forecast !== map && !group.boats
      && (!isDry(forecast, group.cellId) || group.route.some(id => !isDry(forecast, id)))
    return travel(threatened ? protectFromWater(group, map, forecast, water.high, log) : group, map)
  })

  for (const [index, group] of groups.entries()) {
    if (group.nextCellId !== null) continue
    const partner = groups.find(other => other.tribeId === group.partner)
    switch (group.task) {
      case 'camp': {
        if (group.food < balance.searchReserve * group.population && group.yieldFactor < 1) {
          const host = availableHosts(group, groups, map)[0]
          if (!host) break
          const reason = 'В засуху местной пищи не хватает даже при наличии воды у стоянки.'
          log.record({
            kind: 'drought', participants: [group.tribeId], cellId: group.cellId, title: 'Засуха у стоянки', reason,
          })
          groups[index] = startVisit(group, host, map)
        } else if (group.port === undefined && tick >= (group.forageRetry ?? 0)
          && (group.food < balance.searchReserve * group.population
            || tick % balance.forageInterval === group.foragePhase)) {
          groups[index] = forage(group, map, tick, random)
        }
        break
      }
      case 'seek':
        if (partner && tick % balance.decisionTicks === 0) groups[index] = startVisit(group, partner, map)
        break
      case 'visit':
        if (partner) groups[index] = meet(group, partner, groups, map, log)
        break
      case 'home': {
        if (!partner) break
        const path = route(map, group.cellId, partner.home, false)
        const trader = describe({ ...group, stone: group.stone + 1 }, 'return',
          'Нести камень к переправе', 'Дома собрали камень. На другом берегу его обменяют на пищу.')
        if (path) groups[index] = course(trader, path)
        break
      }
      case 'refuge':
        if (partner) prepareRescue(group, partner, groups, map)
        break
      case 'launch':
        if (partner && tick % balance.decisionTicks === 0) groups[index] = launch(group, partner, map, log)
        break
      case 'outbound':
        if (partner) groups[index] = embark(group, partner, groups, map)
        break
      case 'inbound':
        // Disembark after synchronizing the passengers below.
        break
      case 'forage':
        const enoughFood = map.cells[group.cellId].food * balance.harvestYield > 1
        groups[index] = describe({ ...group, harvestUntil: tick + balance.harvestTicks },
          'field', 'Собрать провизию', enoughFood
            ? 'В этих угодьях можно пополнить запас.'
            : 'На этих угодьях пищи мало. Сбор может не покрыть даже текущий расход.')
        break
      case 'field': {
        if (group.harvestUntil === undefined || tick < group.harvestUntil
          || group.food < (group.forageReturnReserve ?? 0)) break
        const path = route(map, group.cellId, group.home, false)
        if (!path) break
        if (group.forageReturnReserve !== undefined) {
          const road = (path.length - 1) * walkTicks * group.population * balance.rations
          const reserve = Math.min(balance.maxFood, group.population + road)
          if (group.food < reserve) {
            groups[index] = { ...group, forageReturnReserve: reserve }
            break
          }
        }
        groups[index] = course(describe(
          group, 'returnFromField', 'Отнести припасы домой', 'Сборщики возвращаются на стоянку.',
        ), path)
        break
      }
      case 'returnFromField': {
        const gained = group.food - (group.forageDepartureFood ?? group.food) > balance.incomeTolerance
        const reason = gained ? 'Запас пополнен после выхода за провизией.' : 'Сбор не покрыл расход припасов за дорогу.'
        groups[index] = describe({ ...group, forageDepartureFood: undefined, forageReturnReserve: undefined },
          'camp', 'Отдохнуть на стоянке', reason, gained ? 'Спокойствие' : 'Тревога')
        break
      }
      case 'return':
      case 'detour':
        groups[index] = describe(group, 'settled', 'Пополнить запасы', 'На этой стоянке снова есть вода и пища.', 'Надежда')
        break
    }
  }

  for (const [index, passenger] of groups.entries()) {
    if (passenger.task !== 'aboard') continue
    const captainIndex = groups.findIndex(group => group.tribeId === passenger.partner)
    const captain = groups[captainIndex]
    groups[index] = {
      ...passenger, cellId: captain.cellId, nextCellId: captain.nextCellId, progress: captain.progress,
      boats: true, route: captain.route,
      trail: passenger.cellId === captain.cellId
        ? passenger.trail
        : [...passenger.trail.slice(1 - balance.trailLimit), captain.cellId],
    }
    if (captain.nextCellId === null) groups[captainIndex] = finishRescue(captain, groups[index], groups, log)
  }

  const flooded = water.flooded
  const communities = flooded === undefined ? groups : groups.map(group => rescueStatus(group, groups, flooded))
  return { communities, rngState }
}
