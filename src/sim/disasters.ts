import { randomStream } from '../world/random'
import type { TribeId, WorldMap } from '../world/types'
import { atWar, crisisAt } from './crisisSite'
import { weatherAt } from './climate'
import { waterDisputes } from './conflict'
import { modern, sampleRisks } from './disasterRisks'
import type { Candidate, RainSamples } from './disasterRisks'
import type { SimState } from './engine'
import type { Chronicle } from './events'
import type { ClimateView, Crisis, CrisisKind } from './protocol'
import { nearby, pathTo } from './societyTravel'
import { trustBetween, welcomes } from './society'
import { course, redirect, type Settlement } from './settlements'

export { eligibleCrises } from './disasterRisks'
export type { RiskFactors } from './disasterRisks'

interface Journey {
  readonly tribeId: TribeId
  readonly home?: number
  readonly foragePhase?: number
}

interface Shelter extends Journey {
  readonly site: number
  readonly forageAt?: number
  readonly origin: number
  readonly cause: string
  readonly host?: TribeId
  readonly arrived?: boolean
  readonly counted?: boolean
  readonly helped?: boolean
}

interface Homeward {
  readonly tribeId: TribeId
  readonly site: number
  readonly cause: string
}

interface FloodDamage {
  readonly tribeId: TribeId
  readonly home: number
  readonly level: number
  readonly impact: Crisis
  readonly returning?: boolean
}

export interface RiskState {
  readonly rain: RainSamples
  readonly nextAt?: number
  readonly sheltered?: readonly Shelter[]
  readonly homeward?: readonly Homeward[]
  readonly floodedHomes?: readonly FloodDamage[]
  readonly forecast?: boolean
  readonly orderAt?: number
}

interface Rule {
  probability: number
  warning: number
  impact: number
  recovery: number
  losses: number
  stores: number
  title: string
  reason: string
}

const rules: Record<CrisisKind, Rule> = {
  earthquake: { probability: 0.012, warning: 0, impact: 42, recovery: 120, losses: 0.025, stores: 0.07,
    title: 'Землетрясение', reason: 'Толчок вызвал обвал и закрыл проход у разлома.' },
  eruption: { probability: 0.009, warning: 45, impact: 65, recovery: 150, losses: 0.04, stores: 0.1,
    title: 'Извержение', reason: 'Пепел и обломки закрыли дорогу у вулкана.' },
  tsunami: { probability: 0.011, warning: 18, impact: 35, recovery: 105, losses: 0.055, stores: 0.13,
    title: 'Цунами', reason: 'После подводного толчка волна накрыла низкий берег.' },
  flood: { probability: 0.047, warning: 50, impact: 48, recovery: 105, losses: 0.03, stores: 0.09,
    title: 'Паводок', reason: 'Продолжительные дожди вывели реку из русла.' },
  fire: { probability: 0.033, warning: 36, impact: 55, recovery: 130, losses: 0.035, stores: 0.12,
    title: 'Лесной пожар', reason: 'В сухом лесу огонь охватил угодья и тропы.' },
  war: { probability: 0.15, warning: 100, impact: 350, recovery: 80, losses: 0.045, stores: 0.13,
    title: 'Война за воду', reason: 'Переговоры сорвались, и общины остановили обмен на общей реке.' },
  damBreak: { probability: 0.025, warning: 42, impact: 55, recovery: 145, losses: 0.045, stores: 0.14,
    title: 'Прорыв плотины', reason: 'Водохранилище переполнилось. Поток затопил русло ниже плотины, а сеть потеряла питание.' },
  plantAccident: { probability: 0.006, warning: 0, impact: 65, recovery: 185, losses: 0.06, stores: 0.16,
    title: 'Авария на АЭС', reason: 'Взрыв остановил реактор и обесточил связанные с ним кварталы.' },
}

interface CrisisOptions {
  /** Probability per eligible region and sampling interval, before local modifiers. */
  probabilities?: Readonly<Partial<Record<CrisisKind, number>>>
  interval?: number
  random?: () => number
}

function seasonal(kind: CrisisKind): boolean {
  return kind === 'flood' || kind === 'fire' || kind === 'damBreak'
}

function hasForecast(state: SimState, candidate: Candidate, tick: number): boolean {
  return tick >= modern && seasonal(candidate.kind)
    && !!state.automation?.cities.some(city => city.tribeId === candidate.tribeId
      && (city.home === undefined || candidate.home === undefined || city.home === candidate.home))
}

function nextCrisis(
  candidates: readonly Candidate[], traces: readonly Crisis[], tick: number, random: () => number, options: CrisisOptions,
) {
  const choices = candidates.flatMap(candidate => {
    const { kind, tribeId, cells } = candidate
    const recently = traces.some(trace => trace.kind === kind && (kind === 'war'
      ? samePair(trace, candidate) : trace.tribeId === tribeId) && tick - trace.until < (kind === 'war' ? 2000 : tick >= modern ? 580 : 1100))
    const contaminated = traces.some(trace => trace.kind === 'plantAccident' && trace.cells.some(id => cells.includes(id)))
    if (recently || contaminated) return []
    const bias = kind === 'flood' && tick < 9000 ? 0.45 : 1
    const weight = Math.max(0, Math.min(1, (options.probabilities?.[kind] ?? rules[kind].probability)
      * (candidate.pressure ?? 1) * bias))
    return weight === 0 ? [] : [{ candidate, weight }]
  })
  const total = choices.reduce((sum, choice) => sum + choice.weight, 0)
  if (total === 0 || random() >= Math.min(1, total)) return undefined
  let pick = random() * total
  for (const { candidate, weight } of choices) {
    pick -= weight
    if (pick < 0) return candidate
  }
  return choices.at(-1)?.candidate
}

function participants(crisis: Pick<Crisis, 'tribeId' | 'other'>): TribeId[] {
  return crisis.other === undefined ? [crisis.tribeId] : [crisis.tribeId, crisis.other]
}

function write(log: Chronicle, crisis: Pick<Crisis, 'tribeId' | 'other' | 'cellId'>,
  kind: string, title: string, reason: string, cause?: string) {
  return log.occur({ kind, title, reason, participants: participants(crisis), cellId: crisis.cellId },
    cause ? [cause] : [])
}

function isAffected(group: Settlement, crisis: Crisis) {
  if (!group.population || group.society?.mergedInto) return false
  if (crisis.kind === 'war') return crisisAt(crisis, group.tribeId, group.home)
  return crisis.cells.includes(group.home) || crisis.cells.includes(group.cellId)
}

function isSource(crisis: Crisis, site: Pick<Journey, 'tribeId' | 'home'>): boolean {
  return crisis.tribeId === site.tribeId && (crisis.home === undefined || site.home === undefined || crisis.home === site.home)
}

// The settlement keeps its forage phase when its permanent home changes.
function follows(entry: Journey, group: Settlement, crisis: Crisis): boolean {
  return entry.tribeId === group.tribeId && (crisis.kind === 'war' || entry.foragePhase === undefined
    ? entry.home === undefined || entry.home === group.home : entry.foragePhase === group.foragePhase)
}

function dry(map: WorldMap, id: number): boolean {
  return map.cells[id].height > map.seaLevel
}

function safeGround(map: WorldMap, crisis: Crisis, id: number): boolean {
  const highWater = crisis.kind === 'flood' || crisis.kind === 'tsunami' || crisis.kind === 'damBreak'
  return !crisis.cells.includes(id) && map.cells[id].height > map.seaLevel + (highWater ? 0.012 : 0)
}

function boatRoutes(map: WorldMap, origin: number, range: number, blocked: ReadonlySet<number>) {
  const water = nearby(map, origin, range - 1, id => !dry(map, id) && !blocked.has(id))
  const paths = new Map(water)
  for (const id of water.keys()) {
    if (dry(map, id)) continue
    for (const next of map.cells[id].neighbors) {
      if (dry(map, next) && !blocked.has(next) && !paths.has(next)) paths.set(next, id)
    }
  }
  return paths
}

interface Refuge {
  site: number
  path: number[]
  boats: boolean
  host?: TribeId
  duration: number
  quality: number
}

function travelDuration(group: Settlement, path: readonly number[], boats: boolean): number {
  // Match the movement rates used by live() and walk().
  const ticks = boats ? 12 : group.society?.skills.includes('tools') ? 21 : 31
  const progress = group.boats === boats && group.nextCellId !== null ? Math.round(group.progress * ticks) : 0
  return (path.length - 1) * ticks + (group.nextCellId === path[1] ? -progress : progress)
}

function chooseRefuge(
  map: WorldMap, group: Settlement, groups: readonly Settlement[], crisis: Crisis, blocked: ReadonlySet<number>,
  vacant?: (id: number) => boolean,
) {
  const range = group.mood === 'Тревога' || group.mood === 'Страх' ? 9 : 7
  const homes = new Map(groups.filter(other => other !== group && other.population > 0
    && !other.society?.mergedInto).map(other => [other.home, other]))
  const land = nearby(map, group.cellId, range, id => dry(map, id) && !blocked.has(id))
  const water = group.society?.skills.includes('boats') ? boatRoutes(map, group.cellId, range, blocked) : undefined
  let best: Refuge | undefined
  for (const [routes, boats] of [[land, false], [water, true]] as const) {
    if (!routes) continue
    for (const site of routes.keys()) {
      if (!safeGround(map, crisis, site) || blocked.has(site) || (vacant && !vacant(site))
        || (crisis.kind === 'war' && site === group.home)) continue
      const host = homes.get(site)
      if (host && (host.cellId !== site || host.nextCellId !== null || !welcomes(host, group)
        || (crisis.kind === 'war' && crisisAt(crisis, host.tribeId, host.home)))) continue
      const path = pathTo(routes, site)
      if (boats && path.length === 1) continue
      const duration = travelDuration(group, path, boats)
      const cell = map.cells[site]
      const quality = Number(!!host) * 2 + cell.food + Number(cell.freshWater) * 0.2
        + Math.min(0.35, (cell.height - map.seaLevel) * 5)
      if (!best || duration < best.duration || (duration === best.duration && quality > best.quality)) {
        best = { site, path, boats, host: host?.tribeId, duration, quality }
      }
    }
  }
  return best
}

function travelTo(group: Settlement, path: readonly number[], boats: boolean, until: number) {
  const camp = { ...group, task: 'camp' as const,
    development: group.development && { ...group.development, forageAt: Math.max(group.development.forageAt, until) } }
  return group.boats === boats ? redirect(camp, path) : course(camp, path, boats)
}

function relocate(group: Settlement, home: number): Settlement {
  return {
    ...group, home, port: undefined,
    society: group.society && { ...group.society, home, port: undefined, waterworks: undefined,
      nuclear: group.society.nuclear === 'operating' ? 'stopped' : group.society.nuclear,
      buildings: group.society.buildings.filter(building => !['port', 'canal', 'dam'].includes(building)) },
  }
}

function exiles(crises: readonly Crisis[]): Set<number> {
  const cells = new Set<number>()
  for (const crisis of crises) {
    if (crisis.kind === 'plantAccident' && crisis.phase !== 'warning') for (const id of crisis.cells) cells.add(id)
  }
  return cells
}

function shelter(
  previous: readonly Settlement[], map: WorldMap, crisis: Crisis, exclusion: ReadonlySet<number>, until: number,
  cause: string, alreadySheltered: readonly Shelter[] = [],
) {
  const blocked = new Set(exclusion)
  if (crisis.phase !== 'warning' && crisis.kind !== 'war') {
    for (const id of crisis.cells) blocked.add(id)
  }
  const sheltered = [...alreadySheltered]
  const communities = previous.map(group => {
    if (!isAffected(group, crisis)) return group
    const index = sheltered.findIndex(entry => follows(entry, group, crisis))
    const existing = sheltered[index]
    if (existing && safeGround(map, crisis, existing.site)
      && ((group.cellId === existing.site && group.nextCellId === null)
        || (group.route.at(-1) === existing.site && !group.route.some(id => blocked.has(id))))) return group

    const refuge = chooseRefuge(map, group, previous, crisis, blocked)
    if (!refuge) return group
    const { site, path, boats, host } = refuge
    const entry = {
      tribeId: group.tribeId, home: group.home, foragePhase: group.foragePhase, site, forageAt: existing?.forageAt ?? group.development?.forageAt,
      origin: existing?.origin ?? group.cellId, cause, host, counted: existing?.counted, helped: existing?.helped,
    }
    if (index < 0) sheltered.push(entry)
    else sheltered[index] = entry
    const planned = travelTo(group, path, boats, until)
    if (planned.nextCellId === null) return planned
    return { ...planned, goal: 'Добраться до убежища', reason: 'Люди идут к безопасному участку по доступному маршруту.' }
  })
  return { communities, sheltered }
}

function shelterArrivals(
  previous: readonly Settlement[], entries: readonly Shelter[], crisis: Crisis, map: WorldMap, log: Chronicle,
) {
  const communities = [...previous]
  const sheltered = entries.map(entry => {
    const index = communities.findIndex(group => follows(entry, group, crisis))
    const group = communities[index]
    if (entry.arrived || !group?.population || group.society?.mergedInto || group.nextCellId !== null
      || group.cellId !== entry.site || !safeGround(map, crisis, entry.site)) return entry

    if (entry.origin === entry.site) return { ...entry, arrived: true }
    const hostIndex = entry.helped ? -1 : communities.findIndex(host => host.tribeId === entry.host && host.population > 0
      && host.cellId === entry.site && host.home === entry.site && host.nextCellId === null && welcomes(host, group))
    const host = communities[hostIndex]
    const relief = host ? Math.max(0, Math.min(group.population * 0.1, host.food - host.population * 1.05)) : 0
    const permanent = crisis.kind === 'plantAccident' && crisis.cells.includes(group.home)
    const trusted = host && trustBetween(host, group) > 0
    const source = trusted
      ? host.memory?.relations.find(relation => relation.tribeId === group.tribeId)?.sourceEventId
      : host?.memory?.beliefs.find(belief => belief.hospitality)?.sourceEventId
    const shelterReason = trusted ? 'Соседи доверяли общине и дали ей убежище.'
      : host ? 'По обычаю гостеприимства соседи дали общине убежище.'
        : 'Жители добрались до безопасного участка.'
    const reason = relief > 0 ? shelterReason + ' Соседи поделились запасами.' : shelterReason
    const event = log.occur({
      kind: host ? 'rescue' : 'evacuation', participants: host ? [group.tribeId, host.tribeId] : [group.tribeId],
      ...(host && { homes: [permanent ? entry.site : group.home, host.home] as const }),
      cellId: entry.site, title: host ? 'Соседи дали убежище' : 'Эвакуация', reason,
    }, source ? [entry.cause, source] : [entry.cause])
    if (host && relief > 0) communities[hostIndex] = { ...host, food: host.food - relief }
    const arrived = { ...group, boats: false, food: group.food + relief, mood: 'Надежда',
      goal: permanent ? 'Обустроить новый дом' : 'Переждать в убежище', reason }
    communities[index] = permanent ? relocate(arrived, entry.site) : arrived
    if (permanent) write(log, { tribeId: group.tribeId, cellId: entry.site }, 'resettled', 'Новый дом',
      'Семьи переселились за пределы зоны отчуждения.', event.id)
    return { ...entry, arrived: true, helped: entry.helped || !!host }
  })
  return { communities, sheltered }
}

function countEvacuees(
  entries: readonly Shelter[], communities: readonly Settlement[], crisis: Crisis, map: WorldMap, atImpact = false,
) {
  let evacuated = 0
  let cityProtected = false
  const sheltered = entries.map(entry => {
    if (entry.counted) return entry
    const group = communities.find(candidate => follows(entry, candidate, crisis))
    if (!group?.population || group.cellId === entry.origin || !safeGround(map, crisis, group.cellId)) return entry

    const leftDanger = atImpact && crisis.cells.includes(entry.origin)
    if (!entry.arrived && !leftDanger) return entry
    evacuated += group.population
    if (leftDanger && isSource(crisis, entry)) cityProtected = true
    return { ...entry, counted: true }
  })
  return { sheltered, evacuated, cityProtected }
}

function homeArrivals(previous: readonly Settlement[], homeward: readonly Homeward[], log: Chronicle) {
  const pending = homeward.filter(entry => previous.some(group => group.population && group.home === entry.site
    && group.tribeId === entry.tribeId))
  const communities = previous.map(group => {
    const index = pending.findIndex(entry => entry.tribeId === group.tribeId && entry.site === group.home)
    const entry = pending[index]
    if (!entry) return group
    if (group.population && group.home === entry.site && group.route.at(-1) === entry.site) return group
    pending.splice(index, 1)
    if (!group.population || group.home !== entry.site || group.cellId !== entry.site || group.nextCellId !== null) return group
    const reason = 'Жители вернулись по открывшемуся маршруту.'
    write(log, { tribeId: group.tribeId, cellId: entry.site }, 'return-home', 'Возвращение домой', reason, entry.cause)
    return { ...group, boats: false, goal: 'Восстановить поселение', reason }
  })
  return { communities, homeward: pending }
}

function floodedHomes(
  groups: readonly Settlement[], crisis: Crisis, map: WorldMap, weather: ClimateView,
): FloodDamage[] {
  if (crisis.kind !== 'flood' && crisis.kind !== 'tsunami') return []
  // River stage rises above the channel with excess seasonal rain. The
  // coastal surge is measured above the sea level at the time of the wave.
  const level = crisis.kind === 'tsunami' ? map.seaLevel + 0.019
    : map.cells[crisis.cellId].height + Math.max(0, weatherAt(map, crisis.cellId, weather).rain - 0.86) * 0.08
  const destructiveDepth = 0.009
  return groups.filter(group => group.population && group.society && !group.society.mergedInto
    && crisis.cells.includes(group.home) && level - map.cells[group.home].height >= destructiveDepth)
    .map(({ tribeId, home }) => ({ tribeId, home, level, impact: crisis }))
}

function isFloodedHome(entry: FloodDamage, group: Settlement): boolean {
  return entry.tribeId === group.tribeId && entry.home === group.home
}

function rehouseFlooded(state: SimState, map: WorldMap, tick: number, log: Chronicle, risks: RiskState) {
  let crises = state.crises ?? []
  const blocked = exiles(crises)
  for (const crisis of crises) {
    if (crisis.kind === 'war' || !(crisis.phase === 'impact' || (crisis.phase === 'recovery' && tick < crisis.until))) continue
    for (const cell of crisis.cells) blocked.add(cell)
  }
  const communities = [...state.communities]
  const sheltered = [...(risks.sheltered ?? [])]
  const pending: FloodDamage[] = []
  function setRefuge(entry: FloodDamage, group: Settlement, site: number): boolean {
    const crisis = crises.find(episode => episode.eventId === entry.impact.eventId)
    if (!crisis || !isSource(crisis, group) || crisis.refuge === site) return false
    crises = crises.map(episode => episode === crisis ? { ...episode, refuge: site } : episode)
    return true
  }
  for (const entry of risks.floodedHomes ?? []) {
    const index = communities.findIndex(group => isFloodedHome(entry, group))
    const group = communities[index]
    if (!group?.population || !group.society || group.society.mergedInto) continue
    const free = (site: number) => !communities.some(other => other !== group && other.population > 0
      && !other.society?.mergedInto && (other.home === site || other.cellId === site || other.route.at(-1) === site))
    const passable = (site: number) => dry(map, site) && !blocked.has(site)
    const homeSafe = passable(entry.home) && free(entry.home)
    const canRebuild = homeSafe && group.cellId === entry.home && group.nextCellId === null
    const destination = group.route.at(-1)
    if (entry.returning && canRebuild) {
      communities[index] = rebuildHome(group, entry, log)
      continue
    }
    const canSail = group.society.skills.includes('boats')
    if (entry.returning && homeSafe && destination === entry.home) {
      const alongWater = group.route.slice(0, -1)
      const validSailing = canSail && !blocked.has(group.cellId)
        && (!dry(map, group.cellId) || alongWater.length > 0)
        && alongWater.every(id => !dry(map, id) && !blocked.has(id))
      if (group.boats ? validSailing : group.route.every(passable)) {
        pending.push(entry)
        continue
      }
    }

    const vacant = (site: number) => passable(site) && map.cells[site].height > entry.level
      && !entry.impact.cells.includes(site) && free(site)
    if (group.nextCellId === null && vacant(group.cellId)) {
      const reason = 'Высокая вода повредила прежние дома. Семьи основали поселение на сухом склоне.'
      setRefuge(entry, group, group.cellId)
      write(log, { tribeId: group.tribeId, cellId: group.cellId }, 'resettled', 'Новый дом', reason, entry.impact.impactId)
      communities[index] = relocate({ ...group, boats: false, mood: 'Надежда', goal: 'Обустроить новый дом', reason },
        group.cellId)
      continue
    }
    if (destination !== undefined && vacant(destination) && !group.route.some(id => blocked.has(id))) {
      pending.push(entry)
      continue
    }

    const refuge = chooseRefuge(map, group, communities, entry.impact, blocked, vacant)
    if (refuge) {
      const reason = 'Община направилась к свободному укрытию на сухом склоне.'
      if (setRefuge(entry, group, refuge.site)) write(log, { tribeId: group.tribeId, cellId: refuge.site },
        'evacuation-rerouted', 'Эвакуация на сухой склон', reason, entry.impact.impactId)
      const tracksEpisode = crises.some(crisis => crisis.eventId === entry.impact.eventId && crisis.phase !== 'trace')
      const tracked = tracksEpisode ? sheltered.findIndex(shelter => follows(shelter, group, entry.impact)) : -1
      if (tracked >= 0) sheltered[tracked] = {
        ...sheltered[tracked], site: refuge.site, host: undefined, arrived: false,
        cause: entry.impact.impactId ?? entry.impact.eventId,
      }
      communities[index] = { ...travelTo(group, refuge.path, refuge.boats, tick + refuge.duration + 1), reason }
      pending.push({ ...entry, returning: false })
      continue
    }

    if (canRebuild) {
      communities[index] = rebuildHome(group, entry, log)
      continue
    }
    const canLeave = homeSafe && passable(group.cellId)
    const land = canLeave ? nearby(map, group.cellId, 12, passable) : undefined
    const water = canLeave && canSail && !land?.has(entry.home)
      ? boatRoutes(map, group.cellId, 12, blocked) : undefined
    const routes = water ?? land
    if (routes?.has(entry.home)) {
      const path = pathTo(routes, entry.home)
      const boats = water !== undefined
      const reason = boats ? 'Свободного склона поблизости нет. Семьи возвращаются на лодках, чтобы отстроить прежний дом.'
        : 'Свободного склона поблизости нет. Вода отступила, и семьи идут отстраивать прежний дом.'
      if (!entry.returning) write(log, { tribeId: group.tribeId, cellId: entry.home },
        'rebuild-planned', 'Решили отстроить прежний дом', reason, entry.impact.impactId)
      communities[index] = { ...travelTo(group, path, boats, tick + travelDuration(group, path, boats) + 1),
        goal: 'Вернуться и отстроить дом', reason }
      pending.push({ ...entry, returning: true })
      continue
    }
    pending.push(entry)
  }
  return { communities, crises, risks: { ...risks, sheltered, floodedHomes: pending } }
}

function rebuildHome(group: Settlement, entry: FloodDamage, log: Chronicle): Settlement {
  const reason = entry.returning ? 'Вода отступила. Семьи вернулись и отстроили дома на прежнем месте.'
    : 'Вода отступила. Семьи отстроили дома на прежнем месте.'
  write(log, { tribeId: group.tribeId, cellId: entry.home }, entry.returning ? 'return-home' : 'home-rebuilt',
    entry.returning ? 'Возвращение и восстановление' : 'Дом восстановлен', reason, entry.impact.impactId)
  return { ...group, boats: false, mood: 'Надежда', goal: 'Восстановить поселение', reason }
}

function finish(
  state: SimState, map: WorldMap, crisis: Crisis, tick: number, log: Chronicle,
  risks: RiskState, cancelled = false,
) {
  const peace = crisis.kind === 'war'
  const reason = peace ? cancelled ? 'Общины договорились делить воду до начала боевых действий.'
    : 'Общины договорились снова открыть обмен и совместно пользоваться водой.'
    : crisis.kind === 'plantAccident' ? 'Питание восстановлено в безопасных районах. Зона отчуждения остаётся.'
      : risks.floodedHomes?.some(entry => entry.impact.eventId === crisis.eventId)
        ? 'Паводок миновал. Семьи из повреждённых домов ищут сухое место или ждут открытия пути домой.'
        : 'Восстановленные пути снова открыты. Жители могут вернуться домой.'
  const event = write(log, crisis, peace ? 'peace' : 'restored', peace ? 'Мирное соглашение' : 'Восстановление',
    reason, cancelled ? crisis.eventId : crisis.impactId ?? crisis.eventId)
  const exclusion = exiles(state.crises ?? [])
  const homeward = [...(risks.homeward ?? [])]
  const communities = state.communities.map(group => {
    if (!group.population || !group.society || group.society.mergedInto) return group
    if (risks.floodedHomes?.some(entry => isFloodedHome(entry, group))) return group
    const sheltered = risks.sheltered?.find(entry => follows(entry, group, crisis))
    if (!sheltered) {
      return isAffected(group, crisis)
        ? { ...group, mood: 'Надежда', goal: peace ? 'Возобновить обмен' : 'Восстановить поселение', reason }
        : group
    }
    const home = group.home
    const homeSafe = dry(map, home) && !exclusion.has(home)
    const reachable = nearby(map, group.cellId, 12, id => !exclusion.has(id) && dry(map, id))
    const seaRoutes = homeSafe && !reachable.has(home) && group.society.skills.includes('boats')
      ? boatRoutes(map, group.cellId, 12, exclusion) : undefined
    const routes = seaRoutes ?? reachable
    const returning = group.cellId !== home && homeSafe && routes.has(home)
    const newHome = !homeSafe && dry(map, group.cellId) && !exclusion.has(group.cellId) && group.nextCellId === null
    if (returning) homeward.push({ tribeId: group.tribeId, site: home, cause: event.id })
    if (newHome) write(log, { tribeId: group.tribeId, cellId: group.cellId }, 'resettled', 'Новый дом',
      'Семьи остались в убежище, поскольку прежнее поселение недоступно.', event.id)
    const path = returning ? pathTo(routes, home) : [group.cellId]
    const current = newHome ? relocate(group, group.cellId) : group
    const boats = returning && !!seaRoutes
    const forageAt = Math.max(tick + (returning ? travelDuration(current, path, boats) + 1 : 0), sheltered.forageAt ?? tick)
    const resumed = travelTo({ ...current, development: current.development && { ...current.development, forageAt } },
      path, boats, forageAt)
    return { ...resumed, mood: 'Надежда', goal: returning ? 'Вернуться домой' : 'Обустроиться', reason }
  })
  const { impactId, ...episode } = crisis
  return { communities, crisis: { ...episode, ...(!cancelled && impactId && { impactId }),
    phase: 'trace' as const, blackout: false, startedAt: tick, until: tick },
    risks: { rain: {}, homeward, floodedHomes: risks.floodedHomes, nextAt: tick + (tick >= modern ? 135 : 330) } }
}

function beginImpact(
  previous: readonly Settlement[], map: WorldMap, weather: ClimateView, crisis: Crisis, tick: number, log: Chronicle,
  risks: RiskState, exclusion: ReadonlySet<number>, cause?: string,
) {
  const rule = rules[crisis.kind]
  const event = write(log, crisis, crisis.kind, rule.title, rule.reason, cause)
  const impact: Crisis = { ...crisis, eventId: crisis.eventId || event.id, impactId: event.id, phase: 'impact',
    startedAt: tick, until: tick + rule.impact, blackout: crisis.kind === 'damBreak' || crisis.kind === 'plantAccident' }
  const damage = floodedHomes(previous, impact, map, weather)
  let losses = 0
  const communities = previous.map(group => {
    const earlyShelter = risks.sheltered?.some(entry => follows(entry, group, impact)
      && impact.cells.includes(entry.origin) && safeGround(map, impact, group.cellId))
    if (!isAffected(group, impact) && !earlyShelter) return group
    if (!group.population || group.society?.mergedInto) return group
    const exposed = impact.kind === 'war' || impact.cells.includes(group.cellId)
    const protection = group.society?.skills.includes('shelter') ? 0.65 : 1
    const lost = exposed ? Math.min(group.population - 1, Math.max(1, Math.round(group.population * rule.losses * protection))) : 0
    losses += lost
    if (lost > 0) write(log, { tribeId: group.tribeId, cellId: group.cellId }, 'loss', 'Потери в общине',
      `Община потеряла жителей: ${lost}.`, event.id)
    const owner = impact.kind === 'plantAccident' && isSource(impact, group)
    return {
      ...group, population: group.population - lost, food: group.food * (1 - rule.stores),
      mood: lost ? 'Скорбь' : earlyShelter ? 'Надежда' : 'Тревога',
      goal: earlyShelter ? group.goal : 'Защитить жителей и запасы', reason: rule.reason,
      society: owner && group.society ? { ...group.society, nuclear: 'stopped' as const } : group.society,
    }
  })
  const counted = countEvacuees(risks.sheltered ?? [], communities, impact, map, true)
  const emergency = shelter(communities, map, impact, exclusion, impact.until + rule.recovery, event.id, counted.sheltered)
  const mainShelter = emergency.sheltered.find(entry => isSource(crisis, entry))
  return {
    communities: emergency.communities,
    crisis: { ...impact, ...(mainShelter && { refuge: mainShelter.site }), losses, evacuated: counted.evacuated,
      ...(risks.forecast && counted.cityProtected && { forecast: true }) },
    risks: { ...risks, sheltered: emergency.sheltered, forecast: undefined, orderAt: undefined,
      floodedHomes: [...(risks.floodedHomes ?? []), ...damage] },
  }
}

function orderEvacuation(
  state: SimState, map: WorldMap, crisis: Crisis, risks: RiskState, cause: string,
) {
  const rule = rules[crisis.kind]
  const evacuation = shelter(state.communities, map, crisis, exiles(state.crises ?? []),
    crisis.until + rule.impact + rule.recovery, cause)
  const refuge = evacuation.sheltered.find(entry => isSource(crisis, entry))?.site
  return { communities: evacuation.communities, crisis: { ...crisis, ...(refuge !== undefined && { refuge }) },
    risks: { ...risks, sheltered: evacuation.sheltered, orderAt: undefined } }
}

function startEpisode(
  state: SimState, map: WorldMap, weather: ClimateView, candidate: Candidate, tick: number, log: Chronicle, risks: RiskState,
) {
  const { kind, tribeId, other, home, otherHome, cellId, cells, offshore } = candidate
  const rule = rules[kind]
  const initial: Crisis = { kind, tribeId, ...(other !== undefined && { other }), ...(home !== undefined && { home }),
    ...(otherHome !== undefined && { otherHome }), cellId, cells,
    eventId: '', phase: 'warning', startedAt: tick, until: tick + rule.warning }
  const exclusion = exiles(state.crises ?? [])
  const offshoreEvent = offshore === undefined ? undefined : write(log, { tribeId, cellId: offshore },
    'underwater-quake', 'Подводный толчок', 'Толчок поднял волну у низкого берега.')
  if (!rule.warning) return beginImpact(state.communities, map, weather, initial, tick, log, risks, exclusion)

  if (tick >= modern && seasonal(kind)) {
    const forecast = hasForecast(state, candidate, tick)
    const event = write(log, initial, forecast ? 'crisis-forecast' : 'crisis-threat',
      forecast ? `Прогноз городских служб: ${rule.title.toLowerCase()}` : `Сезонная угроза: ${rule.title.toLowerCase()}`,
      forecast ? 'Модель обнаружила опасность. Город предупредил жителей до начала эвакуации.'
        : 'Наблюдения показали опасные условия. Службы проверяют, нужно ли объявить эвакуацию.')
    const ordinaryLead = 24
    return { communities: state.communities, crisis: { ...initial, eventId: event.id },
      risks: { ...risks, forecast, orderAt: forecast ? tick + 1 : initial.until - ordinaryLead } }
  }

  const event = write(log, initial, kind === 'war' ? 'war-threat' : 'warning',
    kind === 'war' ? 'Угроза войны' : `Предупреждение: ${rule.title.toLowerCase()}`,
    kind === 'war' ? 'Две общины оспаривают доступ к обмелевшей реке.' : 'Угроза обнаружена. Жители ищут безопасные места.',
    offshoreEvent?.id)
  const crisis = { ...initial, eventId: event.id }
  if (kind === 'war') {
    const communities = state.communities.map(group => crisisAt(crisis, group.tribeId, group.home)
      ? { ...group, mood: 'Тревога', goal: 'Договориться о воде', reason: event.reason } : group)
    return { communities, crisis, risks }
  }
  return orderEvacuation(state, map, crisis, risks, event.id)
}

function samePair(first: Crisis, second: Pick<Crisis, 'tribeId' | 'home' | 'other' | 'otherHome'>): boolean {
  const sameHome = (a: number | undefined, b: number | undefined) => a === undefined || b === undefined || a === b
  return (first.tribeId === second.tribeId && first.other === second.other
      && sameHome(first.home, second.home) && sameHome(first.otherHome, second.otherHome))
    || (first.tribeId === second.other && first.other === second.tribeId
      && sameHome(first.home, second.otherHome) && sameHome(first.otherHome, second.home))
}

function replaceEpisode(crises: readonly Crisis[], previous: Crisis | undefined, next: Crisis): readonly Crisis[] {
  return [...crises.filter(crisis => {
    if (crisis === previous) return false
    if (crisis.phase !== 'trace' || crisis.kind !== next.kind) return true
    if (next.kind === 'war') {
      if (!samePair(crisis, next)) return true
      // Negotiations leave the last battle on the map. Only a new completed
      // battle replaces it, alongside any older ceasefire for the same pair.
      return crisis.impactId !== undefined && !(next.phase === 'trace' && next.impactId !== undefined)
    }
    return previous !== undefined || next.kind === 'plantAccident' || crisis.tribeId !== next.tribeId
  }), next]
}

export function createCrisisStepper(options: CrisisOptions = {}) {
  const interval = Math.max(1, Math.floor(options.interval ?? 100))
  return function stepCrises(input: SimState, map: WorldMap, weather: ClimateView, tick: number, log: Chronicle):
    { communities: readonly Settlement[]; crises: readonly Crisis[]; risks?: RiskState } {
    const episodes = input.crises ?? []
    const current = episodes.find(crisis => crisis.phase !== 'trace')
    let previous = input
    if (input.risks?.homeward?.length) {
      const completed = homeArrivals(previous.communities, input.risks.homeward, log)
      previous = { ...previous, communities: completed.communities,
        risks: { ...input.risks, homeward: completed.homeward } }
    }
    if (current && previous.risks?.sheltered?.some(entry => !entry.arrived)) {
      const arrivals = shelterArrivals(previous.communities, previous.risks.sheltered, current, map, log)
      const counted = current.phase === 'warning' ? undefined
        : countEvacuees(arrivals.sheltered, arrivals.communities, current, map)
      const crisis = counted?.evacuated
        ? { ...current, evacuated: (current.evacuated ?? 0) + counted.evacuated } : current
      previous = { ...previous, communities: arrivals.communities,
        crises: crisis === current ? episodes : replaceEpisode(episodes, current, crisis),
        risks: { ...previous.risks, sheltered: counted?.sheltered ?? arrivals.sheltered } }
    }
    if (previous.risks?.floodedHomes?.length) {
      previous = { ...previous, ...rehouseFlooded(previous, map, tick, log, previous.risks) }
    }
    const { communities, risks: prior } = previous
    const crises = previous.crises ?? []
    const active = crises.find(crisis => crisis.phase !== 'trace')
    const risks = prior ?? { rain: {} }
    if (active) {
      if (active.phase === 'warning' && risks.orderAt !== undefined && tick >= risks.orderAt && tick < active.until) {
        const warning = risks.forecast ? active.eventId : write(log, active, 'warning',
          `Предупреждение: ${rules[active.kind].title.toLowerCase()}`,
          'Службы подтвердили угрозу и объявили эвакуацию.', active.eventId).id
        const departure = orderEvacuation(previous, map, active, risks, warning)
        return { communities: departure.communities, crises: replaceEpisode(crises, active, departure.crisis), risks: departure.risks }
      }
      if (tick < active.until) return { communities, crises, risks }
      if (active.phase === 'recovery') {
        const done = finish(previous, map, active, tick, log, risks)
        return { communities: done.communities, crises: replaceEpisode(crises, active, done.crisis), risks: done.risks }
      }
      if (active.phase === 'impact') {
        write(log, active, 'recovery', 'Началось восстановление', 'Непосредственная угроза миновала. Жители восстанавливают повреждённые места.', active.impactId ?? active.eventId)
        const recovery: Crisis = { ...active, phase: 'recovery', startedAt: tick, until: tick + rules[active.kind].recovery }
        return { communities, crises: replaceEpisode(crises, active, recovery), risks }
      }
      if (active.kind === 'war' && !waterDisputes(communities, previous.links ?? [], map, weather).some(({ first, second }) =>
        atWar(active, first.tribeId, first.home, second.tribeId, second.home))) {
        const done = finish(previous, map, active, tick, log, risks, true)
        return { communities: done.communities, crises: replaceEpisode(crises, active, done.crisis), risks: done.risks }
      }
      const impact = beginImpact(communities, map, weather, active, tick, log, risks, exiles(crises), active.eventId)
      return { communities: impact.communities, crises: replaceEpisode(crises, active, impact.crisis), risks: impact.risks }
    }
    if (tick < 300 || tick % interval !== 0) return { communities, crises, risks: prior }
    const sample = sampleRisks(previous, map, weather, tick, risks.rain)
    const sampled = { ...risks, rain: sample.rain }
    const random = options.random ?? randomStream(previous.seed, 'regional crises', tick)
    const candidate = tick >= (risks.nextAt ?? 0) ? nextCrisis(sample.candidates, crises, tick, random, options) : undefined
    if (!candidate) return { communities: commissionStations(previous, map, weather, tick, log), crises, risks: sampled }
    const episode = startEpisode(previous, map, weather, candidate, tick, log, sampled)
    return { communities: episode.communities, crises: replaceEpisode(crises, undefined, episode.crisis), risks: episode.risks }
  }
}

function commissionStations(state: SimState, map: WorldMap, weather: ClimateView, tick: number, log: Chronicle): readonly Settlement[] {
  if (tick < 16000 || tick % 300 !== 0 || weather.rain >= 0.88) return state.communities
  let changed: Settlement[] | undefined
  for (const [index, group] of state.communities.entries()) {
    const { society, home } = group
    const site = map.cells[home]
    if (!society || society.nuclear || society.mergedInto || !society.buildings.includes('city')
      || !society.skills.includes('engineering') || !society.skills.includes('power')
      || group.population < 55 || group.food < group.population * 1.2 || site.height <= map.seaLevel + 0.018
      || !site.freshWater || state.crises?.some(crisis => crisis.kind === 'plantAccident' && crisis.cells.includes(home))) continue
    const random = randomStream(state.seed, `nuclear station ${group.tribeId}`, tick)
    if (random() >= 0.33) continue
    write(log, { tribeId: group.tribeId, cellId: home }, 'nuclear-opened', 'АЭС введена в работу',
      'Город построил атомную станцию у источника воды для охлаждения.')
    changed ??= [...state.communities]
    changed[index] = { ...group, society: { ...society, nuclear: 'operating' } }
  }
  return changed ?? state.communities
}

export const stepCrises = createCrisisStepper()
