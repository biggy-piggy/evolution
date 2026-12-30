import { generateWorld } from '../world/generate'
import { randomStream } from '../world/random'
import { tribes } from '../world/types'
import type { TribeId, WorldMap } from '../world/types'
import { chronicle } from './events'
import type { Community, Snapshot, StoryEvent } from './protocol'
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
  return initializeGame(generateWorld(seed))
}

export function snapshotOf({ tick, seaLevel, communities, events }: SimState): Snapshot {
  return {
    tick, seaLevel, events,
    communities: communities.map(({
      tribeId, cellId, nextCellId, progress, trail, route, boats, population, food, mood, goal, reason,
    }): Community => ({ tribeId, cellId, nextCellId, progress, trail, route, boats, population, food, mood, goal, reason })),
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
  const seaLevel = state.climate ? waterAt(tick, state.climate) : state.seaLevel
  const map = seaLevel === state.seaLevel ? state.map : { ...state.map, seaLevel }
  const log = chronicle(tick, state.events)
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
  while (next.tick < target) next = step(next)
  return next.tick === next.endTick ? finish(next) : next
}
