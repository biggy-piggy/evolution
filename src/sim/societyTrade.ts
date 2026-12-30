import type { TribeId, WorldMap } from '../world/types'
import { accessTo, tradeSuspended, obstructed, type DisruptedMap } from './impact'
import { capturedCity } from './cityPower'
import { atWar } from './crisisSite'
import type { Chronicle } from './events'
import { foodCapacity } from './population'
import type { DevelopedSettlement } from './population'
import type { Connection, Skill } from './protocol'
import { isBlocked, isDry, route } from './route'
import { canBridge } from './settlements'
import { nearby, pathTo } from './societyTravel'

interface Shore {
  readonly access: ReadonlyMap<number, number>
  readonly landings: readonly number[]
}

interface Passage {
  readonly path: readonly number[]
  readonly span: readonly number[]
  readonly score: number
  readonly shallow: boolean
}

export type CargoKey = TribeId | `${TribeId}:${number}`

export interface Cargo {
  readonly path: readonly number[]
  readonly seaborne: boolean
  readonly arrival: number
  readonly sender: TribeId
  readonly senderHome?: number
  readonly food: number
  readonly stone: number
}

// Climate replaces cells for weather and shore cover. World starts and the height graph are stable.
const shoresByWorld = new WeakMap<WorldMap['starts'], Map<number, Shore>>()
const passagesByWorld = new WeakMap<WorldMap['starts'], Map<string, Passage | null>>()
const tideLimit = 0
const bridgeDepth = -0.02
const maxBridgeEdges = 14
const firstPlanningTick = 6000

function shore(map: WorldMap, home: number): Shore {
  let cache = shoresByWorld.get(map.starts)
  if (!cache) shoresByWorld.set(map.starts, cache = new Map())
  const saved = cache.get(home)
  if (saved) return saved
  const access = nearby(map, home, 18, id => map.cells[id].height > tideLimit)
  const landings = [...access.keys()].filter(id => map.cells[id].height > tideLimit
    && map.cells[id].neighbors.some(next => map.cells[next].height <= tideLimit))
  const result = { access, landings }
  cache.set(home, result)
  return result
}

export function nearCoast(map: WorldMap, group: DevelopedSettlement): boolean {
  return shore(map, group.home).landings.length > 0
}

function passage(map: WorldMap, from: DevelopedSettlement, to: DevelopedSettlement): Passage | null {
  let cache = passagesByWorld.get(map.starts)
  if (!cache) passagesByWorld.set(map.starts, cache = new Map())
  const left = from.society.port
  const right = to.society.port
  const key = `${from.home}:${left}:${to.home}:${right}`
  if (cache.has(key)) return cache.get(key)!
  const origin = shore(map, from.home)
  const destination = shore(map, to.home)
  const departure = left === undefined ? origin.landings : origin.landings.filter(id => id === left)
  const arrivals = right === undefined ? destination.landings : destination.landings.filter(id => id === right)
  // Only permanent geography belongs in the cache. Check hazards again on each journey.
  const high = { ...map, seaLevel: tideLimit, hazards: undefined }
  const dry = departure.length && arrivals.length ? route(high, from.home, to.home, false) : null
  const arrivalPaths = arrivals.map(id => ({ id, path: pathTo(destination.access, id).reverse() }))
  let best: Passage | null = null
  if (departure.length && arrivals.length) {
    // Reuse a search queue for neighboring docks. Construct a span only when its score improves.
    const queue = new Int32Array(map.cells.length)
    const parent = new Int32Array(map.cells.length)
    const distance = new Uint8Array(map.cells.length)
    const visited = new Uint16Array(map.cells.length)
    let run = 0
    for (const [depth, maxEdges] of [[bridgeDepth, maxBridgeEdges], [-0.065, 24]] as const) {
      for (const dock of departure) {
        run++
        let count = 1
        queue[0] = dock
        visited[dock] = run
        distance[dock] = 0
        for (let cursor = 0; cursor < count; cursor++) {
          const id = queue[cursor]
          if (distance[id] >= maxEdges - 1) continue
          for (const next of map.cells[id].neighbors) {
            const height = map.cells[next].height
            if (visited[next] === run || height <= depth || height > tideLimit) continue
            visited[next] = run
            distance[next] = distance[id] + 1
            parent[next] = id
            queue[count++] = next
          }
        }
        const start = pathTo(origin.access, dock)
        for (const { id: arrival, path: end } of arrivalPaths) {
          if (arrival === dock) continue
          for (const edge of map.cells[arrival].neighbors) {
            if (edge === dock || visited[edge] !== run) continue
            const score = start.length + end.length - 2 + (distance[edge] + 1) * 0.8
            if (score >= (best?.score ?? Infinity) || (dry && dry.length - 1 < score * 1.28)) continue
            const span = [arrival]
            for (let id = edge; id !== dock; id = parent[id]) span.push(id)
            span.push(dock)
            span.reverse()
            best = { span, path: [...start, ...span.slice(1, -1), ...end], score, shallow: depth === bridgeDepth }
          }
        }
      }
      if (best) break
    }
  }
  cache.set(key, best)
  return best
}

function crossingSpan(map: WorldMap, path: readonly number[]): readonly number[] | null {
  const first = path.findIndex(id => !isDry(map, id))
  if (first === -1) return []
  if (first === 0 || !isDry(map, path.at(-1)!)) return null
  const last = path.findIndex((id, index) => index > first && isDry(map, id))
  if (path.slice(last + 1).some(id => !isDry(map, id))) return null
  return path.slice(first - 1, last + 1)
}

function sameCells(left: readonly number[], right: readonly number[]): boolean {
  return left === right || (left.length === right.length && left.every((id, index) => id === right[index]))
}

function sailing(group: DevelopedSettlement) {
  return group.society.skills.includes('boats')
}

function constructPort(group: DevelopedSettlement, dock: number, tick: number, log: Chronicle): DevelopedSettlement {
  if (group.society.port !== undefined || tick < 12000 || !sailing(group) || !group.society.skills.includes('trade')
    || group.food < group.population * 0.65 || group.development.materials < 16) return group
  log.record({ kind: 'build-port', participants: [group.tribeId], cellId: dock, title: 'Порт',
    reason: 'Поселение построило причал на доступном берегу для рейсов к соседям.' }, ['learn-boats', 'learn-trade'])
  return { ...group, society: { ...group.society, port: dock, buildings: [...group.society.buildings, 'port'] },
    development: { ...group.development, materials: group.development.materials - 16 } }
}

function contact(from: DevelopedSettlement, to: DevelopedSettlement, cellId: number, log: Chronicle): DevelopedSettlement {
  const borrowed = from.society.skills.find(skill => transferable.includes(skill) && !to.society.skills.includes(skill))
  if (!borrowed) return to
  log.record({ kind: `shared-${borrowed}`, participants: [from.tribeId, to.tribeId], cellId, title: 'Обмен опытом',
    reason: 'Путники передали соседям практический навык при встрече.' }, [`learn-${borrowed}`, 'trade'])
  return { ...to, society: { ...to.society, skills: [...to.society.skills, borrowed] } }
}

const transferable: readonly Skill[] = ['tools', 'fire', 'shelter', 'boats', 'farming', 'herding', 'storage', 'engineering']

function sentFromLeft(cargo: Cargo, left: DevelopedSettlement) {
  return cargo.senderHome === undefined ? cargo.sender === left.tribeId : cargo.senderHome === cargo.path[0]
}

function withCargo(group: DevelopedSettlement, partner: CargoKey, cargo: Cargo | undefined): DevelopedSettlement {
  return { ...group, development: { ...group.development, cargo: { ...group.development.cargo, [partner]: cargo } } }
}

function stopShipment(
  key: CargoKey, cargo: Cargo, left: DevelopedSettlement, right: DevelopedSettlement, log: Chronicle, map: DisruptedMap,
): [DevelopedSettlement, DevelopedSettlement] {
  const sender = sentFromLeft(cargo, left) ? left : right
  const unpacked = { ...sender, food: Math.min(foodCapacity(sender), sender.food + cargo.food),
    development: { ...sender.development, materials: sender.development.materials + cargo.stone } }
  const participants = [left.tribeId, right.tribeId]
  const causes = map.disruptions?.filter(c => c.kind === 'war'
    ? atWar(c, left.tribeId, left.home, right.tribeId, right.home)
    : c.cells.some(id => cargo.path.includes(id))).map(c => c.impactId ?? c.eventId) ?? []
  if (map.lockdown?.eventId && [left, right].some(group => capturedCity(map.lockdown, group.tribeId, group.home))) {
    causes.push(map.lockdown.eventId)
  }
  const trade = { homes: [left.home, right.home], sender: sender === left ? 0 : 1 } as const
  const loss = { kind: 'trade-loss', participants, cellId: sender.home, trade,
    title: 'Рейс остановлен', reason: 'Маршрут стал недоступен. Припасы и материалы вернули отправителю.' }
  if (causes.length) log.occur(loss, causes)
  else log.record(loss)
  return [withCargo(sender === left ? unpacked : left, key, undefined), sender === right ? unpacked : right]
}

function routeOpen(link: Connection, map: WorldMap, land: WorldMap): boolean {
  if (link.mode === 'bridge') {
    return isDry(map, link.span[0]) && isDry(map, link.span.at(-1)!)
      && link.path.every(id => isDry(map, id) || link.span.includes(id))
  }
  if (link.mode === 'ferry') return sameCells(link.span, crossingSpan(map, link.path) ?? [])
  return link.path.every(id => isDry(land, id))
}

function exchange(
  link: Connection, key: CargoKey, left: DevelopedSettlement, right: DevelopedSettlement, tick: number, log: Chronicle,
): [Connection, DevelopedSettlement, DevelopedSettlement] {
  const seaborne = link.mode === 'ferry' || !!link.ferryActive
  const participants = [left.tribeId, right.tribeId]
  const cargo = left.development.cargo?.[key]
  if (cargo) {
    if (tick < cargo.arrival) return [link, left, right]
    const receiver = sentFromLeft(cargo, left) ? right : left
    const sender = receiver === right ? left : right
    const landing = receiver === right ? link.span.at(-1) : link.span[0]
    const arrived = {
      ...receiver, food: Math.min(foodCapacity(receiver), receiver.food + cargo.food),
      development: { ...receiver.development, materials: receiver.development.materials + cargo.stone },
      trust: receiver.trust.includes(sender.tribeId) ? receiver.trust : [...receiver.trust, sender.tribeId],
    }
    const acknowledged = { ...sender, trust: sender.trust.includes(receiver.tribeId) ? sender.trust : [...sender.trust, receiver.tribeId] }
    const trade = { homes: [left.home, right.home], sender: sender === left ? 0 : 1 } as const
    log.record({ kind: cargo.seaborne ? 'trade' : 'land-trade', participants, cellId: landing ?? arrived.home, trade,
      title: cargo.seaborne ? 'Груз на другом берегу' : 'Обмен по суше',
      reason: cargo.seaborne ? 'После рейса между причалами припасы и материалы поступили соседям.'
        : 'Караван прошёл весь путь и передал припасы и материалы соседям.' }, ['build-port', 'learn-boats', 'crossing'])
    const received = contact(sender, arrived, arrived.home, log)
    const returned = contact(receiver, acknowledged, acknowledged.home, log)
    if (cargo.seaborne && link.mode === 'ferry' && link.trips === 2) {
      const firstTrade = log.events.find(event => event.kind === 'trade'
        && event.participants[0] === left.tribeId && event.participants[1] === right.tribeId
        && (event.trade ? event.trade.homes[0] === left.home && event.trade.homes[1] === right.home
          : event.cellId === link.span[0] || event.cellId === link.span.at(-1)))
      log.occur({ kind: 'joint-trade', participants, trade, cellId: landing ?? arrived.home,
        title: 'Третий рейс между берегами', reason: 'Лодки снова доставили припасы и материалы. Оба берега готовы к общему делу.',
      }, firstTrade ? [firstTrade.id] : [])
    }
    const completed = (group: DevelopedSettlement) => ({ ...group, society: { ...group.society, trips: group.society.trips + 1 } })
    return [{ ...link, trips: link.trips + 1 },
      withCargo(completed(receiver === left ? received : returned), key, undefined),
      completed(receiver === right ? received : returned)]
  }
  if (tick % 120 !== 0 || (seaborne && (left.society.port !== link.span[0] || right.society.port !== link.span.at(-1)))) {
    return [link, left, right]
  }
  const eligible = (group: DevelopedSettlement) => group.food > group.population * 1.05 && group.development.materials >= 3
  const preferred = link.trips % 2 === 0 ? left : right
  const alternate = preferred === left ? right : left
  const sender = eligible(preferred) ? preferred : eligible(alternate) ? alternate : undefined
  if (!sender || (!seaborne && link.mode === 'trail' && link.path.length > 44)) return [link, left, right]
  const waterSteps = seaborne ? link.span.length - 1 : 0
  const landSteps = link.path.length - 1 - waterSteps
  const duration = waterSteps * 12 + landSteps * (link.mode === 'trail' ? 22 : 9)
  const food = Math.min(3.5, (sender.food - sender.population) * 0.35)
  const shipment = { path: link.path, seaborne, arrival: tick + Math.max(12, duration),
    sender: sender.tribeId, senderHome: sender.home, food, stone: 2 }
  const provisioned = { ...sender, food: sender.food - food - 0.6,
    development: { ...sender.development, materials: sender.development.materials - shipment.stone } }
  return [link, withCargo(sender === left ? provisioned : left, key, shipment), sender === right ? provisioned : right]
}

function buildBridge(
  link: Connection, left: DevelopedSettlement, right: DevelopedSettlement, map: WorldMap, tick: number, occupied: ReadonlySet<number>, log: Chronicle,
): [Connection, DevelopedSettlement, DevelopedSettlement] {
  if (link.mode !== 'ferry' || tick < 15000 || !canBridge(
    Number(left.society.port === link.span[0]) + Number(right.society.port === link.span.at(-1)),
    link.trips, left.society.skills.includes('engineering') && right.society.skills.includes('engineering'),
  )) return [link, left, right]
  if (!left.society.skills.includes('transport') || !right.society.skills.includes('transport')
    || link.span.some(id => occupied.has(id))) return [link, left, right]
  const length = link.span.length - 1
  const inspired = left.mood === 'Воодушевление' || right.mood === 'Воодушевление'
  const cost = (inspired ? 12 : 16) + length * 2
  if (length < 2 || length > maxBridgeEdges || left.development.materials < cost || right.development.materials < cost
    || link.span.slice(1, -1).some(id => map.cells[id].height <= bridgeDepth || isDry(map, id))) return [link, left, right]
  log.record({ kind: 'bridge', participants: [left.tribeId, right.tribeId], cellId: link.span[Math.floor(length / 2)],
    title: 'Мост между берегами', reason: 'Два порта оплатили мост после повторных рейсов. Инженеры нашли мелководье для опор.' },
  ['crossing', 'trade', 'build-port', 'learn-engineering'])
  const invest = (group: DevelopedSettlement) => ({ ...group, development: { ...group.development, materials: group.development.materials - cost } })
  return [{ ...link, mode: 'bridge' }, invest(left), invest(right)]
}

function landRoute(map: WorldMap, a: DevelopedSettlement, b: DevelopedSettlement): Connection | undefined {
  // Residents can evacuate an unsafe origin. Caravans need two operational endpoints.
  if (isBlocked(map, a.home) || isBlocked(map, b.home)) return undefined
  const path = route(map, a.home, b.home, false)
  if (!path || path.length > 52 || path.length < 2) return undefined
  return { from: a.tribeId, to: b.tribeId, path, mode: 'trail', span: [], trips: 0 }
}

function preparePassages(groups: readonly DevelopedSettlement[], map: WorldMap, tick: number): void {
  const pairCount = groups.length * (groups.length - 1) / 2
  let remaining = tick - (firstPlanningTick - 2 * pairCount)
  if (remaining < 0 || remaining % 2 !== 0) return
  // Spread the first route searches across steps before the migration era opens.
  for (let first = 0; first < groups.length; first++) for (let second = first + 1; second < groups.length; second++) {
    if (remaining === 0) {
      if (groups[first].population > 0 && groups[second].population > 0) passage(map, groups[first], groups[second])
      return
    }
    remaining -= 2
  }
}

export function connect(
  groups: DevelopedSettlement[], previous: readonly Connection[], map: DisruptedMap, forecast: WorldMap, tick: number, log: Chronicle,
): readonly Connection[] {
  if (tick < firstPlanningTick) {
    preparePassages(groups, map, tick)
    return previous
  }
  const links: Connection[] = []
  const occupied = new Set(previous.filter(link => link.mode === 'bridge').flatMap(link => link.span))
  const planning = tick % 180 === 0 || tick === firstPlanningTick
  // The left settlement holds the cargo for the route, even on a return trip.
  // Preserve single-town keys and disambiguate different homes of one people.
  for (const [index, town] of groups.entries()) {
    if (town.development.tradeKey || !groups.some(g => g !== town && g.tribeId === town.tribeId)) continue
    groups[index] = { ...town, development: { ...town.development, tradeKey: `${town.tribeId}:${town.home}` } }
  }
  const pairs: { i: number; j: number; key: CargoKey; saved?: Connection; passage?: Passage | null }[] = []
  for (let i = 0; i < groups.length; i++) for (let j = i + 1; j < groups.length; j++) {
    const a = groups[i]
    const b = groups[j]
    if (a.population === 0 || b.population === 0 || a.home === b.home) continue
    const saved = previous.find(link => link.from === a.tribeId && link.to === b.tribeId
      && link.path[0] === a.home && link.path.at(-1) === b.home)
    const legacy = a.development.cargo?.[b.tribeId]
    const key = legacy?.path.at(-1) === b.home ? b.tribeId : b.development.tradeKey ?? b.tribeId
    if (saved || planning || a.development.cargo?.[key]) pairs.push({ i, j, key, saved,
      passage: planning && !saved?.span.length ? passage(map, a, b) : undefined })
  }
  // Retain operating docks first. New pairs compete for a shore by accessibility and foundation depth.
  pairs.sort((a, b) => Number(!!b.saved?.span.length) - Number(!!a.saved?.span.length)
    || (b.saved?.mode === 'ferry' ? b.saved.trips : 0) - (a.saved?.mode === 'ferry' ? a.saved.trips : 0)
    || Number(!!b.passage?.shallow) - Number(!!a.passage?.shallow)
    || (a.passage?.score ?? Infinity) - (b.passage?.score ?? Infinity))
  const booked = new Set<TribeId>()
  for (const { i, j, key, saved, passage: candidate } of pairs) {
    let left = groups[i]
    let right = groups[j]
    const cargo = left.development.cargo?.[key]
    const onDetour = !!(cargo && saved?.detour && sameCells(cargo.path, saved.detour))
    const current = saved && accessTo(map, saved, forecast, onDetour)
    const blocked = current?.closed && !current.ferryActive && !current.detour
    const path = current?.detour ?? current?.path
    // An existing trip follows current conditions. Forecasts still protect new departures.
    const active = cargo && current && path && !blocked && sameCells(cargo.path, path)
      && (cargo.seaborne
        ? current.span.length > 0 && sameCells(current.span, crossingSpan(map, current.path) ?? [])
        : !current.ferryActive && current.mode !== 'ferry' && (onDetour || routeOpen(current, map, map)))
    const stopped = cargo && !active
    if (stopped) [left, right] = stopShipment(key, cargo, left, right, log, map)
    if (current?.detour) {
      const { detour, ...road } = current
      const trail: Connection = { ...road, mode: 'trail', path: detour }
      const [trip, sender, neighbor] = stopped ? [trail, left, right] as const : exchange(trail, key, left, right, tick, log)
      groups[i] = sender
      groups[j] = neighbor
      const keepTrail = road.closed || sender.development.cargo?.[key]
      links.push({ ...(keepTrail ? current : road), trips: trip.trips })
      continue
    }
    const embargo = tradeSuspended(map, left.tribeId, left.home, right.tribeId, right.home)
    if (embargo || blocked) {
      groups[i] = left
      groups[j] = right
      if (current) {
        if (current.span.length) {
          booked.add(left.tribeId)
          booked.add(right.tribeId)
        }
        const bypass = !embargo && current.mode === 'trail' && obstructed(map, current)
          ? landRoute(forecast, left, right) : undefined
        links.push(bypass ?? current)
      }
      continue
    }
    const viable = current && (active || routeOpen(current, map, forecast))
    let link = viable ? current : undefined
    const preferred = candidate ?? (saved?.mode === 'ferry' && !viable ? passage(map, left, right) : undefined)
    if (!link || (planning && preferred && !link.span.length)) {
      if (preferred && !booked.has(left.tribeId) && !booked.has(right.tribeId)
        && (left.society.port === undefined || left.society.port === preferred.span[0])
        && (right.society.port === undefined || right.society.port === preferred.span.at(-1))) {
        // Keep the preferred ports paired while their shared corridor is still partly exposed.
        booked.add(left.tribeId)
        booked.add(right.tribeId)
        const span = crossingSpan(map, preferred.path)
        if (!active && span && ((span.length > 0 && sailing(left) && sailing(right))
          || (span.length === 0 && preferred.path.every(id => isDry(forecast, id))))) {
          if (span.length || !link || !sameCells(link.path, preferred.path)) {
            link = { from: left.tribeId, to: right.tribeId, path: preferred.path, span, trips: 0, mode: span.length ? 'ferry' : 'trail' }
          }
          if (!span.length) log.record({ kind: 'crossing', participants: [left.tribeId, right.tribeId],
            homes: [left.home, right.home],
            cellId: preferred.span[Math.floor(preferred.span.length / 2)], title: 'Открытый перешеек',
            reason: 'Море отступило. Обнажившееся мелководье стало тропой между поселениями.' })
        }
      }
      if (!link && (planning || saved)) link = landRoute(forecast, left, right)
    }
    if (link && obstructed(map, link)) link = landRoute(forecast, left, right)
    if (!link) {
      groups[i] = left
      groups[j] = right
      continue
    }
    if (link.span.length) {
      booked.add(left.tribeId)
      booked.add(right.tribeId)
    }
    if (link.mode === 'ferry') {
      left = constructPort(left, link.span[0], tick, log)
      right = constructPort(right, link.span.at(-1)!, tick, log)
    }
    if (link.mode === 'trail' && link.trips > 0 && tick >= 12000 && left.society.skills.includes('trade')
      && right.society.skills.includes('trade') && left.development.materials >= 5 && right.development.materials >= 5) {
      log.record({ kind: 'road', participants: [left.tribeId, right.tribeId], cellId: link.path[Math.floor(link.path.length / 2)],
        title: 'Дорога между поселениями', reason: 'Торговцы укрепили используемую сухопутную тропу.' }, ['land-trade', 'learn-trade'])
      link = { ...link, mode: 'road' }
      left = { ...left, development: { ...left.development, materials: left.development.materials - 5 } }
      right = { ...right, development: { ...right.development, materials: right.development.materials - 5 } }
    }
    const [built, first, second] = buildBridge(link, left, right, map, tick, occupied, log)
    if (built.mode === 'bridge') for (const id of built.span) occupied.add(id)
    const accessible = accessTo(map, built)
    const [traveled, sender, neighbor] = stopped || (accessible.closed && !accessible.ferryActive)
      ? [accessible, first, second] as const : exchange(accessible, key, first, second, tick, log)
    groups[i] = sender
    groups[j] = neighbor
    links.push(traveled)
  }
  return links.sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to))
}
