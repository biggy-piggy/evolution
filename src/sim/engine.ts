import { generateWorld } from '../world/generate'
import { randomStream } from '../world/random'
import { tribes } from '../world/types'
import type { TribeId, WorldMap } from '../world/types'
import { chronicle } from './events'
import { updateClimate } from './climate'
import { evolve, foundSocieties } from './evolution'
import { describeCommunity, remember } from './history'
import type { Snapshot, StoryEvent, Waterwork } from './protocol'
import { establish, moveSettlements, shoreForecastTicks } from './settlements'
import type { Settlement, SettlementOptions } from './settlements'
import { finalTick } from './time'

interface Climate {
  readonly water: readonly (readonly [tick: number, level: number])[]
  readonly shoreline: { cellId: number; sill: number }
}

export interface SimState extends Snapshot {
  readonly seed: string
  readonly rngState: number
  readonly map: WorldMap
  /** Untouched terrain for seasonal recovery. Scripted crossings use their own water curve. */
  readonly geography?: WorldMap
  readonly endTick: number
  readonly highWater: number
  readonly climate?: Climate
  readonly communities: readonly Settlement[]
}

interface GameOptions {
  tick?: number
  endTick?: number
  climate?: Climate
  settlements?: Partial<Record<TribeId, SettlementOptions>>
}

export function initializeGame(map: WorldMap, options: GameOptions = {}): SimState {
  const { tick = 0, endTick = finalTick, climate, settlements = {} } = options
  const rngState = Math.floor(randomStream(map.seed, 'simulation', 0)() * 2 ** 32)
  return {
    tick, seed: map.seed, rngState, map, seaLevel: map.seaLevel, endTick, climate,
    highWater: Math.max(map.seaLevel, ...(climate?.water.map(([, level]) => level) ?? [])),
    communities: establish(map, settlements), events: [],
  }
}

export function newGame(seed: string): SimState {
  const geography = generateWorld(seed)
  const { map, weather } = updateClimate(geography, geography, 0)
  const game = initializeGame(map)
  return remember({
    ...game, geography, weather, links: [],
    communities: foundSocieties(map, weather, game.communities),
  })
}

export function snapshotOf({ tick, seaLevel, communities, events, weather, links, history, coastline }: SimState): Snapshot {
  return {
    tick, seaLevel, events,
    communities: communities.map(describeCommunity),
    ...(weather && { weather, links, history, coastline }),
  }
}

function waterAt(tick: number, climate: Climate): number {
  let [start, level] = climate.water[0]
  for (const [end, target] of climate.water.slice(1)) {
    if (tick <= end) return level + (target - level) * ((tick - start) / (end - start))
    start = end
    level = target
  }
  return level
}

function step(state: SimState): SimState {
  const tick = state.tick + 1
  const log = chronicle(tick, state.events)
  if (state.geography) {
    const works: Waterwork[] = []
    for (const { society, population } of state.communities) {
      if (population && society?.waterworks && !society.mergedInto) {
        works.push({ ...society.waterworks, canal: society.buildings.includes('canal'),
          dam: society.buildings.includes('dam') })
      }
    }
    const { map, weather, nextWater } = updateClimate(state.geography, state.map, tick, state.weather, works)
    const development = evolve(state.communities, state.links ?? [], state.rngState, map, weather, tick, nextWater, log)
    return { ...state, tick, map, weather, seaLevel: map.seaLevel, ...development, events: log.events }
  }
  const seaLevel = state.climate ? waterAt(tick, state.climate) : state.seaLevel
  const map = seaLevel === state.seaLevel ? state.map : { ...state.map, seaLevel }
  const shoreline = state.climate?.shoreline
  if (shoreline) {
    const { cellId, sill } = shoreline
    if (state.seaLevel >= sill && seaLevel < sill) {
      log.record({
        kind: 'crossing', participants: [], cellId, title: 'Открылся перешеек',
        reason: 'Море отступило и обнажило тропу между бухтами.',
      })
    } else if (state.seaLevel < state.highWater && seaLevel >= state.highWater) {
      log.record({
        kind: 'flood', participants: [], cellId, title: 'Вода вернулась',
        reason: 'Вода вернулась к прежним берегам и затопила перешеек.',
      }, ['crossing'])
    }
  }

  const nextWater = state.climate ? Math.max(seaLevel, waterAt(tick + shoreForecastTicks, state.climate)) : seaLevel
  const movement = moveSettlements(
    state.communities, map, tick, state.rngState,
    { next: nextWater, high: state.highWater, flooded: shoreline ? seaLevel >= shoreline.sill : undefined },
    log,
  )
  return { ...state, tick, map, seaLevel, ...movement, events: log.events }
}

function finish(state: SimState): SimState {
  if (state.geography) {
    const population = state.communities.reduce((total, group) => total + group.population, 0)
    const bridge = state.links?.find(link => link.mode === 'bridge')
    const crossing = bridge?.span[Math.floor(bridge.span.length / 2)]
    const landmark = state.events.find(event => event.kind === 'bridge'
      && bridge && event.participants.includes(bridge.from) && event.participants.includes(bridge.to))
    const event: StoryEvent = {
      id: 'finished', tick: state.tick, kind: 'finished', title: 'Партия завершена',
      participants: state.communities.map(group => group.tribeId),
      cellId: crossing ?? state.communities[0].society?.home ?? state.communities[0].cellId,
      reason: (bridge ? 'Мост связывает два берега. ' : '') +
        'Население планеты — ' + population.toLocaleString('ru-RU') + '. Выберите народ, чтобы увидеть историю его земли.',
      causeIds: landmark ? [landmark.id] : [],
    }
    return { ...state, events: [...state.events, event] }
  }
  const outcome = [...state.events].reverse().find(event => event.kind === 'rescue' || event.kind === 'detour')
  const traveler = state.communities.find(group => group.tribeId === outcome?.participants[0])
  let title = 'Партия завершена'
  let reason = outcome?.reason ?? 'Наступил последний шаг партии.'
  if (outcome?.kind === 'rescue') {
    const [guest, host] = outcome.participants.map(id => tribes[id].name)
    title = `${host} спасли ${guest}`
  } else if (outcome?.kind === 'detour') {
    const [guestId, hostId] = outcome.participants
    const guest = tribes[guestId].name
    const host = tribes[hostId].name
    const destination = state.map.starts.find(camp => camp.tribeId === hostId)
    if (destination && traveler?.cellId === destination.cellId) {
      title = `${guest} добрались до ${host}`
      reason = `После отказа соседей ${guest} добрались до стоянки ${host} по суше. Там они нашли воду и пищу.`
    } else {
      title = `${guest} ушли к ${host}`
    }
  }
  const event: StoryEvent = {
    id: 'finished',
    tick: state.tick,
    kind: 'finished',
    participants: outcome?.participants ?? state.communities.map(community => community.tribeId),
    cellId: traveler?.cellId ?? state.communities[0].cellId,
    reason,
    causeIds: outcome ? [outcome.id] : [],
    title,
  }
  return { ...state, events: [...state.events, event] }
}

export function advance(state: SimState, steps: number): SimState {
  const target = Math.min(state.endTick, state.tick + Math.max(0, Math.floor(steps)))
  if (!(target > state.tick)) return state
  let next = state
  while (next.tick < target) {
    const previous = next
    next = step(previous)
    if (next.tick === next.endTick) next = finish(next)
    if (next.geography) next = remember(next, previous)
  }
  return next
}
