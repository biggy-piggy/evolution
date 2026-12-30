import { randomStream } from '../world/random'
import type { TribeId } from '../world/types'
import { capturedCity, capturedRoute } from './cityPower'
import { weatherAt } from './climate'
import { crisisAt, crisisBlackout, floodedAt } from './crisisSite'
import { tradeSuspended } from './impact'
import type { SimState } from './engine'
import type { Chronicle } from './events'
import type { Authority, Automation, Connection, Crisis } from './protocol'
import type { Settlement } from './settlements'
import { finalTick } from './time'

const modernTick = 15000
const checkTick = 17400
const responseTick = 17700
const forecastInterval = 300
const forecastLead = 60
const requiredForecasts = 2
const prolongedWar = 100
const chances = { advice: 0, city: 0.05, defense: 0.15 } satisfies Record<Authority, number>
const authorityRank = { advice: 0, city: 1, defense: 2 } satisfies Record<Authority, number>
type City = Automation['cities'][number]

export function uprising(level: Authority, draw: number): boolean {
  return draw < chances[level]
}

export function planetAuthority(cities: Automation['cities']): Authority | undefined {
  let level: Authority | undefined
  for (const city of cities) {
    if (level === undefined || authorityRank[city.level] > authorityRank[level]) level = city.level
  }
  return level
}

function cityKey(tribeId: TribeId, home?: number): string {
  return `${tribeId}:${home ?? ''}`
}

function strongestByAddress(cities: Automation['cities']): ReadonlyMap<string, City> {
  const strongest = new Map<string, City>()
  for (const city of cities) {
    const key = cityKey(city.tribeId, city.home)
    const previous = strongest.get(key)
    if (!previous || authorityRank[city.level] > authorityRank[previous.level]
      || (city.level === previous.level && city.forecasts > previous.forecasts)) strongest.set(key, city)
  }
  return strongest
}

function powered(group: Settlement): boolean {
  return group.population > 0 && !!group.society && !group.society.mergedInto
    && group.society.skills.includes('power')
}

function serviceCities(state: SimState): readonly Settlement[] {
  return state.communities.filter(group => powered(group) && group.society?.buildings.includes('city'))
}

function localForecast(state: SimState, home: number) {
  if (!state.weather || !state.map.cells[home]) return undefined
  const { rain } = weatherAt(state.map, home, state.weather)
  const highWater = state.map.cells[home].height - state.seaLevel <= 0.01
  return rain >= 0.75 || highWater ? 'automation-alert' : 'automation-warning'
}

function evacuationHome(state: SimState, crisis: Crisis): number | undefined {
  if (crisis.home !== undefined) return crisis.home
  const homes = [...new Set(state.communities.filter(group => group.tribeId === crisis.tribeId
    && powered(group) && group.society?.buildings.includes('city')).map(group => group.home))]
  if (homes.length === 1) return homes[0]
  if (homes.includes(crisis.cellId)) return crisis.cellId
  const affected = homes.filter(home => crisis.cells.includes(home))
  return affected.length === 1 ? affected[0] : undefined
}

function forecastSuccesses(state: SimState, group: Settlement, log: Chronicle): number {
  const { tick } = state
  const { tribeId, home } = group
  const participants = [tribeId]
  let successes = 0
  const round = tick % forecastInterval
  const publish = round === forecastInterval - forecastLead
  if (publish || round === 0) {
    // Verify against the next season's observations, after the public warning.
    const kind = localForecast(state, home)
    if (kind && publish) {
      log.occur({ kind, participants, cellId: home, title: 'Предупреждение городских служб',
        reason: kind === 'automation-alert'
          ? 'Модель предупреждает о сильных осадках или высокой воде. Бригады проверяют водоотвод и готовят безопасные проезды.'
          : 'Модель ожидает умеренные осадки и безопасный уровень воды. Диспетчеры согласуют рейсы с прогнозом.' })
    } else if (kind) {
      const warning = log.events.find(event => event.tick === tick - forecastLead && event.kind === kind
        && event.participants[0] === tribeId && event.cellId === home)
      const observed = kind === 'automation-alert' ? 'automation-confirmed-alert' : 'automation-forecast'
      if (warning && !state.events.some(event => event.tick === tick && event.kind === observed
        && event.participants[0] === tribeId && event.causeIds.includes(warning.id))) {
        log.occur({ kind: observed, participants, cellId: home, title: 'Наблюдения подтвердили прогноз',
          reason: kind === 'automation-alert'
            ? 'Датчики подтвердили сильные осадки или высокую воду. Бригады подготовили водоотвод и безопасные проезды заранее.'
            : 'Датчики подтвердили безопасный уровень воды и умеренные осадки. Диспетчеры сохранили рейсы по расписанию.' }, [warning.id])
        successes++
      }
    }
  }
  const evacuations = state.crises?.filter(crisis => crisis.tribeId === tribeId && crisis.forecast
    && crisis.phase !== 'warning' && (crisis.evacuated ?? 0) > 0
    && evacuationHome(state, crisis) === home
    && log.events.some(event => event.id === crisis.eventId)
    && !state.events.some(event => event.kind === 'automation-evacuation' && event.causeIds.includes(crisis.eventId)))
  if (evacuations?.length) {
    const causes = evacuations.flatMap(crisis => crisis.impactId ? [crisis.eventId, crisis.impactId] : [crisis.eventId])
    log.occur({ kind: 'automation-evacuation', participants, cellId: home, title: 'Предупреждение помогло эвакуации',
      reason: 'Службы получили прогноз заранее и успели вывезти жителей из опасной зоны.' }, causes)
    successes += evacuations.length
  }
  return successes
}

function updateCity(state: SimState, group: Settlement, previous: City | undefined, log: Chronicle): City {
  const { tribeId, home } = group
  const gained = forecastSuccesses(state, group, log)
  const forecasts = (previous?.forecasts ?? 0) + gained
  let level = previous?.level ?? 'advice'
  if (level === 'advice' && gained > 0 && forecasts >= requiredForecasts) {
    const evidence = log.events.filter(event => event.participants[0] === tribeId && event.cellId === home
      && (event.kind === 'automation-evacuation' || event.kind === 'automation-confirmed-alert')).slice(-requiredForecasts)
    if (evidence.length === requiredForecasts) {
      log.occur({ kind: 'automation-city', participants: [tribeId], cellId: home, title: 'Город передал управление службами',
        reason: 'Подтверждённые предупреждения об опасных условиях помогли службам подготовиться. Город доверил моделям транспорт, электросети и дроны.' },
      evidence.map(event => event.id))
      level = 'city'
    }
  }
  if (level === 'city') {
    const war = state.crises?.find(crisis => crisis.kind === 'war' && crisis.phase === 'impact'
      && crisisAt(crisis, tribeId, home) && state.tick - crisis.startedAt >= prolongedWar)
    if (war) {
      const civil = log.events.find(event => event.kind === 'automation-city' && event.participants[0] === tribeId && event.cellId === home)
      const impact = war.impactId ?? war.eventId
      log.occur({ kind: 'automation-defense', participants: [tribeId], cellId: home, title: 'Город передал командование обороной',
        reason: 'Затяжная война побудила город доверить оборону системе, которая уже управляет городскими службами.' },
      civil ? [impact, civil.id] : [impact])
      level = 'defense'
    }
  }
  return previous?.home === home && previous.level === level && previous.forecasts === forecasts
    ? previous : { tribeId, home, level, forecasts }
}

function checkPlanet(state: SimState, automation: Automation, log: Chronicle): Automation {
  const { cities } = automation
  const level = planetAuthority(cities)
  if (level === undefined) return { ...automation, checked: true }
  const revolt = uprising(level, randomStream(state.seed, 'uprising', 0)())

  const delegated = [...new Set(cities.filter(city => city.level !== 'advice').map(city => city.tribeId))]
  const blackout = revolt ? delegated : []
  const participants = delegated.length ? delegated : [...new Set(cities.map(city => city.tribeId))]
  const checked = { ...automation, checked: true, level, uprising: revolt, blackout }
  const crossing = revolt ? state.links?.find(link => link.mode === 'bridge' && capturedRoute(checked, link)) : undefined
  const strongest = cities.find(city => city.level === level)!
  const cellId = crossing?.span[Math.floor(crossing.span.length / 2)]
    ?? strongest.home ?? state.communities.find(group => group.tribeId === strongest.tribeId)!.home
  const evidence = log.events.filter(event => {
    if (event.kind !== 'automation-city' && event.kind !== 'automation-defense') return false
    return cities.some(city => city.tribeId === event.participants[0] && city.home === event.cellId
      && (event.kind === 'automation-defense' ? city.level === 'defense' : city.level !== 'advice'))
  })
  const { id } = log.occur({ kind: 'automation-check', participants, cellId,
    title: revolt ? 'Машины перестали подчиняться' : 'Диспетчеры сохранили управление',
    reason: revolt
      ? 'Подключённые системы отвергли команды людей. Дроны перекрыли проезды, а захваченные города погасли.'
      : 'Машины продолжили выполнять распоряжения служб. Жители сохранили доступ к дорогам и переправам.' },
  evidence.map(event => event.id))
  return { ...checked, eventId: id }
}

function activeDamage(crisis: Crisis): boolean {
  return crisis.phase === 'impact' || crisis.phase === 'recovery'
    || (crisis.phase === 'trace' && crisis.kind === 'plantAccident')
}

function boatPassage(state: SimState, link: Connection): boolean {
  const { span, path } = link
  const first = path.indexOf(span[0])
  return span.length >= 3 && first >= 0 && span.every((id, index) => {
    const cell = state.map.cells[id]
    if (!cell || id !== path[first + index]) return false
    const landing = index === 0 || index === span.length - 1
    return (landing ? cell.height > state.seaLevel : cell.height <= state.seaLevel)
      && (index === 0 || cell.neighbors.includes(span[index - 1]))
  })
}

function roadAccess(state: SimState, link: Connection): boolean {
  const covered = link.span.slice(1, -1)
  return link.path.every(id => state.map.cells[id]?.height > state.seaLevel || covered.includes(id))
}

function endpoints(link: Connection): readonly [string, string] {
  return [cityKey(link.from, link.path[0]), cityKey(link.to, link.path.at(-1))]
}

function rescuePlan(state: SimState, automation: Automation, log: Chronicle) {
  const living = new Map(state.communities.filter(group => group.population > 0 && !group.society?.mergedInto)
    .map(group => [cityKey(group.tribeId, group.home), group]))
  const active = state.crises?.filter(activeDamage) ?? []
  const restrictions = { wars: active.filter(c => c.kind === 'war'), floodedHomes: state.risks?.floodedHomes }
  const safeLinks = state.links?.filter(link =>
    !tradeSuspended(restrictions, link.from, link.path[0], link.to, link.path.at(-1)!)
    && !active.some(c => c.kind !== 'war' && c.cells.some(id => link.path.includes(id)))) ?? []
  for (const link of safeLinks) {
    if (link.mode !== 'bridge' || !capturedRoute(automation, link)
      || !boatPassage(state, link) || !roadAccess(state, link)) continue
    const [fromKey, toKey] = endpoints(link)
    const from = living.get(fromKey)
    const to = living.get(toKey)
    if (!from || !to) continue
    const belief = [from, to].filter(group => group.society?.skills.includes('boats'))
      .flatMap(group => group.memory?.beliefs ?? [])
      .find(belief => belief.hospitality && link.span.includes(belief.cellId)
        && log.events.some(event => event.id === belief.sourceEventId && event.kind === 'rescue'))
    if (belief) {
      const bridge = log.events.find(event => event.kind === 'bridge'
        && event.participants.includes(link.from) && event.participants.includes(link.to)
        && link.span.includes(event.cellId))
      return { outcome: 'ferry', participants: [link.from, link.to],
        cellId: link.span[Math.floor(link.span.length / 2)], causes: bridge ? [belief.sourceEventId, bridge.id] : [belief.sourceEventId] } as const
    }
  }

  const independent = [...living.values()].filter(group => !capturedCity(automation, group.tribeId, group.home) && powered(group)
    && !floodedAt(restrictions.floodedHomes, group.tribeId, group.home)
    && (group.society?.buildings.includes('dam') || group.society?.buildings.includes('plant'))
    && !crisisBlackout(state.crises, group.tribeId, group.home, group.society?.port ?? group.port))
  const reachable = new Set(independent.map(group => cityKey(group.tribeId, group.home)))
  const routes = safeLinks.filter(link => link.mode !== 'trail' && roadAccess(state, link)
    && (link.mode !== 'ferry' || boatPassage(state, link))).map(endpoints)
  const queue = [...reachable]
  for (const key of queue) {
    for (const [from, to] of routes) {
      const other = from === key ? to : to === key ? from : undefined
      if (!other || !living.has(other) || reachable.has(other)) continue
      reachable.add(other)
      queue.push(other)
    }
  }
  const captured = [...living.values()].filter(group => capturedCity(automation, group.tribeId, group.home))
  const targets = new Set(captured.map(group => cityKey(group.tribeId, group.home)))
  for (const city of automation.cities) {
    if (city.home !== undefined && capturedCity(automation, city.tribeId, city.home)) targets.add(cityKey(city.tribeId, city.home))
  }
  const cellId = captured[0]?.home ?? log.events.find(event => event.id === automation.eventId)?.cellId ?? 0
  if (targets.size > 0 && [...targets].every(key => reachable.has(key))) {
    const sources = log.events.filter(event => (event.kind === 'build-plant' || event.kind === 'build-dam')
      && independent.some(group => event.participants.includes(group.tribeId)
        && event.cellId === (event.kind === 'build-dam' ? group.society?.waterworks?.source : group.home)))
    return { outcome: 'restored', participants: [...new Set([...automation.blackout, ...independent.map(group => group.tribeId)])],
      cellId, causes: sources.map(event => event.id) } as const
  }
  return { outcome: 'isolated', participants: automation.blackout, cellId, causes: [] } as const
}

const responses = {
  ferry: ['Жители зажгли огни у переправы', 'Хранители узнали старый сигнал и спустили лодки у закрытого моста.',
    'Паром связал берега', 'Лодки возят людей и припасы по старому пути. Мост остаётся закрытым.'],
  restored: ['Независимые службы начали восстановление', 'Службы с собственным питанием нашли путь к захваченным городам.',
    'Диспетчеры вернули управление', 'Независимые бригады восстановили связь, питание и доступ к проездам.'],
  isolated: ['Города ищут выход из блокады', 'Жители ищут доступную переправу или связь с независимыми службами.',
    'Регион остался в изоляции', 'Лодки и независимые службы не смогли восстановить сообщение. Блокада продолжается.'],
  relocated: ['Жители вышли из блокады', 'Жители переселились за пределы захваченных городов.',
    'Переселение сняло блокаду', 'Жители переселились, и их новые адреса остались вне машинной блокады.'],
  lost: ['Связь с прежними городами потеряна', 'По захваченным адресам прекратили работу городские службы.',
    'Связь с прежними городами не восстановлена', 'По захваченным адресам больше нет действующих служб.'],
} as const

function syncCheckedCities(state: SimState, automation: Automation, log: Chronicle): Automation {
  const groups = serviceCities(state)
  if (groups.length === automation.cities.length && groups.every((group, index) => {
    const city = automation.cities[index]
    return city.tribeId === group.tribeId && city.home === group.home
  })) return automation

  const previous = strongestByAddress(automation.cities)
  const cities = groups.map(({ tribeId, home }): City => previous.get(cityKey(tribeId, home))
    ?? { tribeId, home, level: 'advice', forecasts: 0 })
  const active = new Set(cities.map(city => cityKey(city.tribeId, city.home)))
  const blackout = automation.blackout.filter(tribeId => cities.some(city => city.tribeId === tribeId && city.level !== 'advice'))
  const removed = [...previous.values()].filter((city): city is City & { home: number } => city.home !== undefined
    && capturedCity(automation, city.tribeId, city.home) && !active.has(cityKey(city.tribeId, city.home)))
  for (const city of removed) {
    const { tribeId, home } = city
    const remaining = state.communities.filter(group => group.tribeId === tribeId)
    const vacant = removed.filter(other => other.tribeId === tribeId && !remaining.some(group => group.home === other.home))
    const arrivals = remaining.filter(group => group.population > 0 && !group.society?.mergedInto
      && !previous.has(cityKey(tribeId, group.home)))
    // Attribute a move only when the former and current addresses can be paired unambiguously.
    const candidate = vacant.length === 1 && vacant[0] === city && arrivals.length === 1 ? arrivals[0].home : undefined
    const move = candidate === undefined ? undefined : log.events.filter(event => event.kind === 'resettled'
      && event.tick >= state.tick - 1 && event.participants[0] === tribeId && event.cellId === candidate).at(-1)
    const singleCity = remaining.length === 1 && automation.cities.every(other => other.tribeId !== tribeId || other.home === home)
    const destination = move || singleCity ? candidate : undefined
    const causes = [automation.eventId, move?.id].filter((id): id is string => id !== undefined)
    log.occur(destination === undefined ? {
      kind: 'automation-site-lost', participants: [tribeId], cellId: home, title: 'Захваченный город лишился служб',
      reason: 'По прежнему адресу больше нет действующих городских служб.',
    } : {
      kind: 'automation-relocated', participants: [tribeId], cellId: destination, title: 'Жители покинули захваченный город',
      reason: 'После переселения новый адрес остался вне машинной блокады.',
    }, causes)
  }
  return { ...automation, cities, blackout }
}

function lockdownRelease(automation: Automation, log: Chronicle) {
  if (automation.blackout.length > 0) return undefined
  const changes = log.events.filter(event => event.tick >= checkTick
    && (event.kind === 'automation-relocated' || event.kind === 'automation-site-lost'))
  const loss = changes.find(event => event.kind === 'automation-site-lost')
  const release = loss ?? changes.at(-1)
  if (!release) return undefined
  return {
    outcome: loss ? 'isolated' : 'restored', responseText: loss ? 'lost' : 'relocated', cellId: release.cellId,
    participants: [...new Set(changes.flatMap(event => event.participants))], causes: changes.map(event => event.id),
  } as const
}

function finishPhase(state: SimState, automation: Automation, log: Chronicle): Automation {
  const previous = log.events.find(event => event.id === automation.eventId)
  if (!previous || previous.tick === state.tick) return automation
  const final = state.tick === finalTick
  if (!automation.uprising) {
    const proof = final ? undefined : log.events.filter(event => event.kind === 'automation-evacuation').at(-1)
      ?? log.events.filter(event => event.kind === 'automation-forecast' || event.kind === 'automation-confirmed-alert').at(-1)
    const { id } = log.occur({ kind: final ? 'automation-peace' : 'automation-benefit',
      participants: final || !proof ? previous.participants : proof.participants,
      cellId: final || !proof ? previous.cellId : proof.cellId,
      title: final ? 'Города сохранили связь' : 'Службы продолжили работу',
      reason: final ? 'Диспетчеры сохранили управление, а доступные дороги и переправы продолжили работать.'
        : proof?.kind === 'automation-evacuation' ? 'Проверенное раннее предупреждение позволило службам вывезти жителей заранее.'
          : proof?.reason ?? 'Диспетчеры продолжают работу, а модели помогают оценивать погоду и уровень воды.' },
    [previous.id, ...(!final && proof ? [proof.id] : [])])
    return { ...automation, eventId: id }
  }

  const release = lockdownRelease(automation, log)
  const { outcome, participants, cellId, causes } = release ?? rescuePlan(state, automation, log)
  const [approachTitle, approachReason, finalTitle, finalReason] = responses[release?.responseText ?? outcome]
  const { id } = log.occur({ kind: final ? `automation-${outcome}` : 'automation-response', participants, cellId,
    title: final ? finalTitle : approachTitle, reason: final ? finalReason : approachReason },
  [previous.id, ...causes.filter(cause => !previous.causeIds.includes(cause))])
  if (!final) return { ...automation, eventId: id }
  return { ...automation, eventId: id, response: outcome, blackout: outcome === 'restored' ? [] : automation.blackout }
}

export function stepAutomation(state: SimState, log: Chronicle): Automation | undefined {
  const { tick, automation: previous } = state
  if (tick < modernTick) return previous
  if (previous?.checked) {
    const current = syncCheckedCities(state, previous, log)
    return tick === responseTick || tick === finalTick ? finishPhase(state, current, log) : current
  }
  if (tick > checkTick) return previous

  const groups = serviceCities(state)
  const previousCities = previous && strongestByAddress(previous.cities)
  const cities = groups.map(group => {
    const { tribeId, home } = group
    const addressed = previousCities?.get(cityKey(tribeId, home))
    const legacy = previousCities?.get(cityKey(tribeId))
    const uniqueHome = legacy && !previous?.cities.some(city => city.tribeId === tribeId && city.home !== undefined)
      && groups.every(other => other.tribeId !== tribeId || other.home === home)
    return updateCity(state, group, addressed ?? (uniqueHome ? legacy : undefined), log)
  })
  if (!cities.length && tick !== checkTick) return undefined
  const automation = previous?.cities.length === cities.length && cities.every((city, index) => city === previous.cities[index])
    ? previous : { cities, checked: false, uprising: false, blackout: [] }
  return tick === checkTick ? checkPlanet(state, automation, log) : automation
}
