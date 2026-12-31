import { planetAuthority, uprising as rollUprising } from '../sim/automation'
import type { SimState } from '../sim/engine'
import type { Automation } from '../sim/protocol'
import type { RuntimeCheckpoint } from '../sim/runtime'
import { finalTick, tickMicros } from '../sim/time'
import { randomStream } from '../world/random'
import { generatorFor, rosterFor } from '../world/tribes'

const schemaVersion = 1
// Bump this when simulation changes can alter a game's continuation.
const rulesVersion = 1
// Milestones of these rules for a full game.
const firstRiskSampleTick = 300
const automationStartsTick = 15000
const automationCheckTick = 17400
const automationResponseTick = 17700
const historyMilestones = [0, 3000, 6000, 7500, 9000, 12000, 15000, automationCheckTick, automationResponseTick]

export type Snapshot = {
  readonly schemaVersion: number
  readonly rulesVersion: number
  readonly carryMicros?: number
  readonly state: SimState
  readonly recording?: RuntimeCheckpoint['recording']
}

export function encode(state: SimState, carryMicros = 0, recording?: RuntimeCheckpoint['recording']): Snapshot {
  return { schemaVersion, rulesVersion, carryMicros, state, ...(recording && { recording }) }
}

type RecordValue = Record<string, unknown>
type Validator = (value: unknown) => boolean

function record(value: unknown): value is RecordValue {
  return typeof value === 'object' && value !== null
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
}

function fields(value: unknown, validate: (entry: RecordValue) => boolean): boolean {
  return record(value) && validate(value)
}

function list(value: unknown, validate: Validator, min = 0): value is unknown[] {
  if (!Array.isArray(value) || value.length < min) return false
  for (const entry of value) if (!validate(entry)) return false
  return true
}

function optional(value: unknown, validate: Validator): boolean {
  return value === undefined || validate(value)
}

const text = (value: unknown): value is string => typeof value === 'string'
const flag = (value: unknown): value is boolean => typeof value === 'boolean'
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const nonnegative = (value: unknown): boolean => finite(value) && value >= 0
const unit = (value: unknown): boolean => finite(value) && value >= 0 && value <= 1
const integer = (value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): value is number =>
  finite(value) && Number.isSafeInteger(value) && value >= min && value <= max
const oneOf = (value: unknown, choices: readonly string[]): boolean => text(value) && choices.includes(value)

const biomes = ['ocean', 'shallow', 'beach', 'grass', 'forest', 'desert', 'rock', 'snow']
const skills = ['tools', 'fire', 'shelter', 'boats', 'farming', 'herding', 'storage', 'trade', 'engineering', 'power', 'transport']
const buildings = ['camp', 'hearth', 'hut', 'field', 'pasture', 'granary', 'village', 'port', 'town', 'canal', 'dam', 'plant', 'city']
const tasks = ['camp', 'forage', 'field', 'returnFromField', 'settled', 'seek', 'visit', 'home', 'return',
  'detour', 'refuge', 'launch', 'outbound', 'inbound', 'aboard']
const crisisKinds = ['earthquake', 'eruption', 'tsunami', 'flood', 'fire', 'war', 'damBreak', 'plantAccident']
const crisisPhases = ['warning', 'impact', 'recovery', 'trace']
const authorities = ['advice', 'city', 'defense']
const uprisingResponses = ['ferry', 'restored', 'isolated']
const automationEventTicks = new Map([
  ['automation-check', automationCheckTick],
  ['automation-response', automationResponseTick],
  ['automation-benefit', automationResponseTick],
  ['automation-peace', finalTick],
  ...uprisingResponses.map(response => [`automation-${response}`, finalTick] as const),
])

function check(valid: unknown, section: string): asserts valid {
  if (!valid) throw new Error(`Сохранение повреждено: ${section}.`)
}

function conditions(value: RecordValue): boolean {
  return finite(value.temperature) && unit(value.rain) && unit(value.snow)
}

function matchesBlackout(blackout: unknown[], expected: ReadonlySet<unknown>): boolean {
  return blackout.length === expected.size && new Set(blackout).size === expected.size
    && blackout.every(tribeId => expected.has(tribeId))
}

function validateState(state: unknown, recording?: unknown): asserts state is SimState {
  check(record(state), 'отсутствует состояние партии')
  const { tick, endTick, map, seed, geography, climate, seasonalMap } = state
  check(integer(endTick, 0, finalTick) && integer(tick, 0, endTick)
    && text(seed) && integer(state.rngState, 0, 0xffffffff)
    && finite(state.seaLevel) && finite(state.highWater), 'неверный шаг, уровень моря или генератор случайных чисел')
  check(record(map) && Array.isArray(map.cells) && map.cells.length > 0, 'отсутствуют ячейки карты')

  // A v2 save already contains its five original camps and geography.
  const generatorVersion = map.generatorVersion === 2 && seed !== 'eyra' ? 2 : generatorFor(seed)
  const roster = new Set<string>(rosterFor(seed, generatorVersion))
  const tribe = (value: unknown): boolean => text(value) && roster.has(value)
  const fullRoster = (groups: unknown[]) => groups.length === roster.size
    && new Set(groups.filter(record).map(group => group.tribeId)).size === roster.size

  const scripted = climate !== undefined
  if (scripted) {
    check([geography, seasonalMap, state.weather, state.links, state.crises, state.risks,
      state.automation, state.history, state.coastline].every(value => value === undefined),
    'смешаны данные полной партии и сценария перешейка')
  } else {
    check(endTick === finalTick && record(geography), 'неверная длительность или отсутствует география полной партии')
    check(geography.generatorVersion === generatorVersion && map.generatorVersion === generatorVersion
      && optional(seasonalMap, value => fields(value, season => season.generatorVersion === generatorVersion)),
    'неверная версия генератора карты')
    check(state.weather !== undefined && state.links !== undefined
      && (tick === 0 || state.crises !== undefined)
      && (tick < firstRiskSampleTick || state.risks !== undefined)
      && (map.hazards === undefined || seasonalMap !== undefined), 'отсутствуют данные климатической симуляции')
  }

  const size = map.cells.length
  const cell = (value: unknown): boolean => integer(value, 0, size - 1)
  const nullableCell = (value: unknown): boolean => value === null || cell(value)
  const cells = (value: unknown): boolean => list(value, cell)
  const pair = (value: unknown): boolean => list(value, cell) && value.length === 2
  const pastTick = (value: unknown): value is number => integer(value, 0, tick)
  const timeline = new Map<string, { tick: number; kind: string }>()
  const eventsAt = new Map<number, string[]>()
  const cityFoundedAt = new Map<string, number>()
  const automationEvents = new Map<number, { id: string; kind: string }>()

  let previousTick = -1
  check(list(state.events, event => fields(event, entry => {
    const { id, tick: at } = entry
    if (!text(id) || id.length === 0 || timeline.has(id) || !pastTick(at) || at < previousTick
      || !text(entry.kind) || !list(entry.participants, tribe) || !cell(entry.cellId)
      || !text(entry.title) || !text(entry.reason) || !list(entry.causeIds, cause => text(cause) && timeline.has(cause))
      || !optional(entry.homes, pair) || !optional(entry.trade, trade => fields(trade, item =>
        pair(item.homes) && (item.sender === 0 || item.sender === 1)))) return false
    const automationTick = automationEventTicks.get(entry.kind)
    if (automationTick !== undefined) {
      if (automationTick !== at || automationEvents.has(at)) return false
      if (at !== automationCheckTick) {
        const causeTick = at === finalTick ? automationResponseTick : automationCheckTick
        const cause = automationEvents.get(causeTick)
        if (!cause || !entry.causeIds.includes(cause.id)) return false
      }
      automationEvents.set(at, { id, kind: entry.kind })
    }
    previousTick = at
    timeline.set(id, { tick: at, kind: entry.kind })
    if (entry.kind === 'build-city' && text(entry.participants[0])) cityFoundedAt.set(entry.participants[0], at)
    const ids = eventsAt.get(at)
    if (ids) ids.push(id)
    else eventsAt.set(at, [id])
    return true
  })), 'неверная последовательность событий')

  const eventBy = (at: number) => (value: unknown): boolean => text(value) && (timeline.get(value)?.tick ?? Infinity) <= at
  const crisisAt = (at: number) => (value: unknown): boolean => fields(value, crisis =>
    oneOf(crisis.kind, crisisKinds) && oneOf(crisis.phase, crisisPhases)
    && integer(crisis.startedAt, 0, at) && integer(crisis.until, crisis.startedAt)
    && eventBy(at)(crisis.eventId) && optional(crisis.impactId, eventBy(at))
    && tribe(crisis.tribeId) && optional(crisis.other, tribe) && cell(crisis.cellId) && list(crisis.cells, cell, 1)
    && [crisis.home, crisis.otherHome, crisis.refuge].every(id => optional(id, cell))
    && [crisis.losses, crisis.evacuated].every(count => optional(count, integer))
    && [crisis.blackout, crisis.forecast].every(mark => optional(mark, flag)))

  const automationAt = (at: number) => (value: unknown): boolean => fields(value, automation => {
    const { checked, uprising, level, response, eventId, blackout, cities } = automation
    if (checked !== (at >= automationCheckTick) || !flag(uprising) || !list(blackout, tribe)
      || !list(cities, city => fields(city, entry => tribe(entry.tribeId)
        && optional(entry.home, cell) && oneOf(entry.level, authorities) && integer(entry.forecasts)))) return false
    if (!checked && cities.length === 0) return false
    const activeCities = cities as Automation['cities']
    if (uprising && !(at === finalTick && response === 'restored')) {
      // After the decision, new cities start at advice and departed cities no longer contribute.
      const delegated = new Set(activeCities.filter(city => city.level !== 'advice').map(city => city.tribeId))
      if (!matchesBlackout(blackout, delegated)) return false
    } else if (blackout.length > 0) return false
    const decision = checked ? automationEvents.get(automationCheckTick) : undefined
    if (at === automationCheckTick) {
      const authority = planetAuthority(activeCities)
      if (level !== authority || (authority !== undefined) !== (decision !== undefined)) return false
      // The archived frame can share its automation record with the live state.
      if (authority !== undefined && uprising !== rollUprising(authority, randomStream(seed, 'uprising', 0)())) return false
    }
    if (!decision) return level === undefined && eventId === undefined && !uprising && response === undefined
    if (!oneOf(level, authorities) || (uprising && level === 'advice')) return false

    if (at < automationResponseTick) return eventId === decision.id && response === undefined
    const reaction = automationEvents.get(automationResponseTick)
    if (reaction?.kind !== (uprising ? 'automation-response' : 'automation-benefit')) return false
    if (at < finalTick) return eventId === reaction.id && response === undefined
    if (uprising ? !oneOf(response, uprisingResponses) : response !== undefined) return false
    const outcome = automationEvents.get(finalTick)
    return outcome?.kind === (uprising ? `automation-${response}` : 'automation-peace') && eventId === outcome.id
  })
  function automationStateAt(value: unknown, at: number, groups: unknown[]): boolean {
    if (value !== undefined) return automationAt(at)(value)
    if (at >= automationCheckTick) return false
    if (at < automationStartsTick) return true
    // Automation sees the cities before evolution can build new ones on this tick.
    return !groups.some(group => fields(group, entry =>
      finite(entry.population) && entry.population > 0 && text(entry.tribeId) && cityFoundedAt.get(entry.tribeId) !== at
      && fields(entry.society, society => !society.mergedInto
        && Array.isArray(society.skills) && society.skills.includes('power')
        && Array.isArray(society.buildings) && society.buildings.includes('city'))))
  }
  const liveCrisis = crisisAt(tick)
  const liveAutomation = automationAt(tick)

  function world(value: unknown): boolean {
    if (!record(value) || value.seed !== seed || !integer(value.generatorVersion, 1)
      || !finite(value.seaLevel) || !flag(value.usedFallback) || !Array.isArray(value.cells)
      || value.cells.length !== size) return false
    for (const [id, terrain] of value.cells.entries()) {
      if (!fields(terrain, entry => entry.id === id
        && list(entry.direction, coordinate => finite(coordinate) && Math.abs(coordinate) <= 1)
        && entry.direction.length === 3 && finite(entry.height) && entry.height > -1
        && unit(entry.moisture) && oneOf(entry.biome, biomes) && nonnegative(entry.food)
        && flag(entry.freshWater) && optional(entry.river, flag) && optional(entry.geology, geology => geology === 'red-sandstone')
        && cells(entry.neighbors) && nullableCell(entry.downstream))) return false
    }
    const { hazards } = value
    const { starts } = value
    return list(value.faces, face => list(face, cell) && face.length === 3)
      && list(starts, start => fields(start, entry => tribe(entry.tribeId) && cell(entry.cellId)), 1)
      && (scripted || fullRoster(starts))
      && optional(hazards, ids => ids instanceof Set && [...ids].every(cell))
      && optional(value.disruptions, entries => list(entries, liveCrisis))
      && optional(value.wars, entries => list(entries, liveCrisis))
      && optional(value.floodedHomes, entries => list(entries, home => fields(home, entry => tribe(entry.tribeId) && cell(entry.home))))
      && optional(value.lockdown, liveAutomation) && optional(value.ferryCell, cell)
  }

  const weather = (value: unknown): boolean => fields(value, entry => {
    const { rivers } = entry
    return list(rivers, cell)
      && optional(entry.outlets, outlets => list(outlets, nullableCell) && outlets.length === rivers.length)
      && conditions(entry) && unit(entry.ice)
      && list(entry.regions, region => fields(region, item => cell(item.cellId) && conditions(item)), 1)
  })

  const links = (value: unknown): boolean => list(value, link => fields(link, entry =>
    tribe(entry.from) && tribe(entry.to) && oneOf(entry.mode, ['trail', 'road', 'ferry', 'bridge'])
    && list(entry.path, cell, 1) && cells(entry.span) && optional(entry.detour, cells)
    && integer(entry.trips) && optional(entry.closed, flag) && optional(entry.ferryActive, flag)))

  const communityAt = (at: number) => (value: unknown): value is RecordValue => fields(value, group =>
    tribe(group.tribeId) && cell(group.cellId) && nullableCell(group.nextCellId) && cells(group.trail) && cells(group.route)
    && unit(group.progress) && integer(group.population) && nonnegative(group.food) && flag(group.boats)
    && [group.mood, group.goal, group.reason].every(text)
    && optional(group.society, society => fields(society, entry => cell(entry.home)
      && list(entry.ancestry, tribe, 1) && optional(entry.mergedInto, tribe) && optional(entry.port, cell)
      && list(entry.skills, skill => oneOf(skill, skills)) && list(entry.buildings, building => oneOf(building, buildings))
      && integer(entry.generation, 1) && unit(entry.endurance) && unit(entry.adaptation) && integer(entry.trips)
      && optional(entry.nuclear, status => oneOf(status, ['operating', 'stopped']))
      && optional(entry.waterworks, works => fields(works, endpoints => cell(endpoints.source) && cell(endpoints.outlet)))
      && fields(entry.local, local => conditions(local) && oneOf(local.biome, biomes) && flag(local.freshWater)
        && nonnegative(local.food))))
    && optional(group.memory, memory => fields(memory, entry => optional(entry.moodUntil, integer)
      && optional(entry.moodReason, text)
      && list(entry.relations, relation => fields(relation, item => tribe(item.tribeId) && integer(item.trust, -2, 2)
        && eventBy(at)(item.sourceEventId) && text(item.reason)))
      && list(entry.beliefs, belief => fields(belief, item => text(item.name) && text(item.reason) && text(item.practice)
        && cell(item.cellId) && integer(item.foundedAt, 0, at) && flag(item.hospitality) && eventBy(at)(item.sourceEventId))))))

  // Old saves may have no recording, or a dense recording beginning at their restore tick.
  if (recording !== undefined) {
    check(Array.isArray(recording) && recording.length > 0 && recording.length <= tick + 1,
      'неверная длина записи')
    const first = tick + 1 - recording.length
    const roster = state.communities
    let expectedTick = first
    check(Array.isArray(roster) && list(recording, row => {
      const at = expectedTick++
      if (!record(row) || row.tick !== at || !list(row.values, finite) || row.values.length !== 2 + 4 * roster.length
        || !unit(row.values[1])) return false
      for (let offset = 2; offset < row.values.length; offset += 4) {
        if (!nonnegative(row.values[offset]) || !unit(row.values[offset + 1])
          || !unit(row.values[offset + 2]) || !unit(row.values[offset + 3])) return false
      }
      const changed = new Set<number>()
      return optional(row.groups, changes => list(changes, pair => {
        if (!Array.isArray(pair) || pair.length !== 2) return false
        const [index, group] = pair
        if (!integer(index, 0, roster.length - 1) || changed.has(index)
          || !communityAt(at)(group) || group.tribeId !== roster[index]?.tribeId) return false
        changed.add(index)
        return true
      })) && (at > first || (changed.size === roster.length && (scripted || !!(row.weather && row.links))))
        && optional(row.weather, weather) && optional(row.links, links)
        && optional(row.crises, items => list(items, crisisAt(at)))
        && optional(row.automation, automationAt(at))
    }), 'неверные данные записи')
  }

  function cargoKey(value: unknown): boolean {
    if (!text(value)) return false
    const [owner, home, ...rest] = value.split(':')
    return tribe(owner) && rest.length === 0 && (home === undefined || (/^\d+$/.test(home) && cell(Number(home))))
  }

  const shipmentValid = (value: unknown): boolean => fields(value, order =>
    list(order.path, cell, 1) && flag(order.seaborne) && integer(order.arrival) && tribe(order.sender)
    && optional(order.senderHome, cell) && nonnegative(order.food) && nonnegative(order.stone))

  const development = (value: unknown): boolean => fields(value, entry =>
    nonnegative(entry.materials) && finite(entry.populationRemainder) && integer(entry.forageAt)
    && optional(entry.tradeKey, cargoKey) && optional(entry.fieldUntil, integer)
    && fields(entry.experience, experience => Object.entries(experience).every(([skill, amount]) =>
      skills.includes(skill) && nonnegative(amount)))
    && optional(entry.cargo, cargo => fields(cargo, items => Object.entries(items).every(([key, shipment]) =>
      cargoKey(key) && optional(shipment, shipmentValid)))))

  const community = communityAt(tick)
  const { communities } = state
  check(list(communities, group => community(group)
    && oneOf(group.task, tasks) && cell(group.home) && optional(group.port, cell)
    && nonnegative(group.yieldFactor) && nonnegative(group.stone) && integer(group.foragePhase)
    && list(group.trust, tribe) && optional(group.partner, tribe) && optional(group.reversing, flag)
    && [group.harvestUntil, group.forageRetry].every(time => optional(time, integer))
    && [group.forageDepartureFood, group.forageReturnReserve].every(amount => optional(amount, nonnegative))
    && (scripted ? optional(group.development, development)
      : group.society !== undefined && development(group.development)), 1)
    && (scripted || fullRoster(communities)), 'неверные данные общин или запланированных перевозок')
  check(optional(state.links, links) && optional(state.weather, weather), 'неверные данные маршрутов или погоды')
  check(optional(state.crises, value => list(value, liveCrisis)), 'неверные данные бедствий')
  check(scripted || automationStateAt(state.automation, tick, communities), 'неверное решение автоматики')
  check(world(map) && map.seaLevel === state.seaLevel
    && optional(geography, world) && optional(seasonalMap, world), 'неверные данные карты')
  check(optional(map.lockdown, value => fields(value, lockdown => record(state.automation)
    && Array.isArray(state.automation.blackout) && Array.isArray(lockdown.blackout)
    && matchesBlackout(lockdown.blackout, new Set(state.automation.blackout)))),
  'отключения автоматики на карте расходятся с состоянием партии')

  const mainFrames = new Set<number>()
  let recordedDecision: unknown
  function matchesDecision(automation: unknown): boolean {
    return record(recordedDecision) && record(automation)
      && automation.level === recordedDecision.level && automation.uprising === recordedDecision.uprising
  }

  function archive(value: unknown, main: boolean): boolean {
    let previous = -1
    return list(value, frame => fields(frame, entry => {
      const { tick: at, communities, events, automation } = entry
      if (!pastTick(at) || at <= previous || !finite(entry.seaLevel) || mainFrames.has(at)) return false
      previous = at
      if (main) mainFrames.add(at)
      if (main && at === automationCheckTick) recordedDecision = automation
      const expectedEvents = eventsAt.get(at) ?? []
      return (main || expectedEvents.length === 0)
        && Array.isArray(events) && events.length === expectedEvents.length
        && expectedEvents.every((id, index) => events[index] === id)
        && list(communities, communityAt(at), 1) && fullRoster(communities)
        && links(entry.links) && weather(entry.weather)
        && optional(entry.crises, crises => list(crises, crisisAt(at)))
        && automationStateAt(automation, at, communities)
        && (at < automationCheckTick || matchesDecision(automation))
    }))
  }
  if (!scripted) {
    check(archive(state.history, true) && optional(state.coastline, value => archive(value, false)), 'неверные данные архива')
    check(historyMilestones.every(at => at > tick || mainFrames.has(at)), 'отсутствует контрольный кадр архива')
    check(tick < automationCheckTick || matchesDecision(state.automation), 'решение автоматики расходится с архивом')
    if (tick === finalTick) {
      check(mainFrames.has(tick) && timeline.get('finished')?.tick === tick
        && timeline.get('finished')?.kind === 'finished', 'отсутствует финал в архиве')
    }
    check([...eventsAt.keys()].every(at => mainFrames.has(at)), 'отсутствует кадр события в архиве')
  }

  const cause = eventBy(tick)
  const journey = (entry: RecordValue): boolean => tribe(entry.tribeId) && cell(entry.site) && cause(entry.cause)
  check(optional(state.risks, value => fields(value, risks =>
    fields(risks.rain, rain => Object.entries(rain).every(([key, sample]) => tribe(key)
      && fields(sample, entry => cell(entry.site) && unit(entry.rain) && unit(entry.upstream))))
    && optional(risks.nextAt, integer) && optional(risks.forecast, flag) && optional(risks.orderAt, integer)
    && optional(risks.homeward, entries => list(entries, item => fields(item, journey)))
    && optional(risks.sheltered, entries => list(entries, item => fields(item, entry =>
      journey(entry) && cell(entry.origin) && optional(entry.home, cell) && optional(entry.host, tribe)
      && optional(entry.foragePhase, integer) && optional(entry.forageAt, integer)
      && [entry.arrived, entry.counted, entry.helped].every(mark => optional(mark, flag)))))
    && optional(risks.floodedHomes, entries => list(entries, item => fields(item, entry =>
      tribe(entry.tribeId) && cell(entry.home) && finite(entry.level) && liveCrisis(entry.impact)
      && optional(entry.returning, flag)))))), 'неверные данные рисков или отложенных переселений')

  check(optional(climate, value => fields(value, climate => {
    let last = -1
    return fields(climate.shoreline, shore => cell(shore.cellId) && finite(shore.sill))
      && list(climate.water, point => {
        if (!Array.isArray(point) || point.length !== 2 || !integer(point[0], last + 1, endTick)
          || !finite(point[1])) return false
        last = point[0]
        return true
      }, 1)
  })), 'неверное расписание уровня моря')
}

export function decodeCheckpoint(snapshot: unknown): RuntimeCheckpoint {
  check(record(snapshot) && integer(snapshot.schemaVersion) && integer(snapshot.rulesVersion),
    'отсутствуют или неверно записаны версии')
  if (snapshot.schemaVersion !== schemaVersion || snapshot.rulesVersion !== rulesVersion) {
    throw new Error('Сохранение несовместимо с текущей версией игры.')
  }
  const { state, carryMicros = 0 } = snapshot
  validateState(state, snapshot.recording)
  const maxCarry = state.tick === state.endTick ? 0 : tickMicros - 1
  check(integer(carryMicros, 0, maxCarry), 'неверная длительность неполного шага')
  return { state, carryMicros, ...(snapshot.recording !== undefined && { recording: snapshot.recording as RuntimeCheckpoint['recording'] }) }
}

export function decode(snapshot: unknown): SimState {
  return decodeCheckpoint(snapshot).state
}
