import type { PlaceFrame, Snapshot, StoryEvent } from '../sim/protocol'
import { finalTick } from '../sim/time'
import type { TribeId } from '../world/types'
import { formatTime } from './session'
import { epochs, epochTicks } from './Timeline'

export interface HistoryPlace {
  cellId: number
  tribeId?: TribeId
  event?: StoryEvent
  framing?: 'bridge' | 'area'
}

export interface HistorySelection {
  place: HistoryPlace
  tick: number
}

export const historyMilestones = [0, epochTicks, 2 * epochTicks, 7500, 3 * epochTicks, 4 * epochTicks, 5 * epochTicks, finalTick]

export function archiveSnapshot(frame: PlaceFrame, events: Snapshot['events']): Snapshot {
  return {
    tick: frame.tick,
    seaLevel: frame.seaLevel,
    communities: frame.communities,
    links: frame.links,
    weather: frame.weather,
    ...(frame.crises && { crises: frame.crises }),
    ...(frame.automation && { automation: frame.automation }),
    events: events.filter(event => event.tick <= frame.tick),
  }
}

export function historyTime(tick: number) {
  const time = formatTime(tick)
  return tick % 10 === 0 ? time : `${time},${tick % 10}`
}

export function historyMoment(tick: number) {
  if (tick === finalTick) return 'Финал'
  if (tick === 7500) return 'Середина переселений'
  return tick % epochTicks === 0 ? epochs[tick / epochTicks]?.[0] : undefined
}

const areaEvents = new Set(['build-port', 'crossing', 'flood', 'road', 'trade'])

export function eventHistoryPlace(event: StoryEvent, snapshot: Snapshot): HistoryPlace {
  const bridge = event.kind === 'bridge' || (event.kind === 'finished' &&
    snapshot.links?.some(link => link.mode === 'bridge' && link.span.includes(event.cellId)))
  return {
    cellId: event.cellId,
    event,
    framing: bridge ? 'bridge' : areaEvents.has(event.kind) ? 'area' : undefined,
  }
}
