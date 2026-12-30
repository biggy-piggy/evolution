import { shorelineChanged } from './climate'
import type { SimState } from './engine'
import type { Building, Community, PlaceFrame, Snapshot } from './protocol'
import type { WorldMap } from '../world/types'

// Exclude AI state, pending orders and the world mesh from browser snapshots.
export function describeCommunity(group: Community): Community {
  const {
    tribeId, cellId, nextCellId, progress, trail, route, boats, population, food, mood, goal, reason, society,
  } = group
  return {
    tribeId, cellId, nextCellId, progress, trail, route, boats, population, food, mood, goal, reason,
    ...(society && { society }),
    ...(group.memory && { memory: group.memory }),
  }
}

export function buildingsAt(group: Community, cellId: number): Building[] {
  const site = group.society
  if (!site || !group.population || site.mergedInto) return []
  return site.buildings.filter(building => {
    if (building === 'port') return (site.port ?? site.home) === cellId
    if (building === 'dam' || building === 'canal') return (site.waterworks?.source ?? site.home) === cellId
    return site.home === cellId
  })
}

function changedPlace(previous: SimState, next: SimState): boolean {
  if (next.events.length !== previous.events.length || next.links?.length !== previous.links?.length) return true
  if (next.automation?.response !== previous.automation?.response
    || next.automation?.checked !== previous.automation?.checked
    || (next.crises?.length ?? 0) !== (previous.crises?.length ?? 0)
    || next.crises?.some((crisis, i) => crisis.phase !== previous.crises?.[i]?.phase
      || crisis.eventId !== previous.crises?.[i]?.eventId)) return true
  const changedShore = (id: number) => {
    const height = next.map.cells[id].height
    return (height > previous.seaLevel) !== (height > next.seaLevel)
  }
  const tide = previous.seaLevel !== next.seaLevel
  for (const [index, group] of next.communities.entries()) {
    const before = previous.communities[index]?.society
    const now = group.society
    if (!now || !before) continue
    if (now.home !== before.home || now.port !== before.port || now.mergedInto !== before.mergedInto
      || now.buildings.length !== before.buildings.length
      || now.buildings.some((building, i) => building !== before.buildings[i])) return true
    if (tide && (changedShore(now.home) || (now.port != null && changedShore(now.port)))) return true
  }
  for (const [index, link] of (next.links ?? []).entries()) {
    const earlier = previous.links?.[index]
    if (earlier?.mode !== link.mode || earlier.from !== link.from || earlier.to !== link.to) return true
    if (earlier.closed !== link.closed || earlier.ferryActive !== link.ferryActive) return true
    if (earlier.detour !== link.detour && (earlier.detour?.length !== link.detour?.length
      || link.detour?.some((id, i) => id !== earlier.detour?.[i]))) return true
    if (earlier.path !== link.path && (earlier.path.length !== link.path.length
      || link.path.some((id, i) => id !== earlier.path[i]))) return true
    if (tide && (link.path.some(changedShore) || link.span.some(changedShore))) return true
  }
  return false
}

/** Keep exact observations for both milestones and shoreline changes, without copying the map. */
export function remember(next: SimState, previous?: SimState): SimState {
  if (!next.weather) return next
  const { tick, seaLevel, weather, links, history = [] } = next
  const milestone = !previous || tick % 3000 === 0 || tick === 7500 || tick === 17400 || tick === 17700
    || changedPlace(previous, next)
  if (!milestone && !shorelineChanged(next.geography ?? next.map, previous.seaLevel, seaLevel)) return next
  const frame: PlaceFrame = {
    tick, seaLevel, weather, links: links ?? [],
    ...(next.crises && { crises: next.crises }),
    ...(next.automation && { automation: next.automation }),
    events: next.events.slice(previous?.events.length ?? 0).map(event => event.id),
    communities: next.communities.map(describeCommunity),
  }
  return milestone ? { ...next, history: [...history, frame] }
    : { ...next, coastline: [...(next.coastline ?? []), frame] }
}

/** Materialize only the two transitions of this shore, never a world per coastal cell. */
export function framesAt(state: Pick<Snapshot, 'tick' | 'history' | 'coastline'>, height: number) {
  const frames = state.history ?? []
  const levels = state.coastline ?? []
  let cursor = 0
  return frames.flatMap((frame, index) => {
    const rows = [frame]
    const until = frames[index + 1]?.tick ?? state.tick + 1
    while (cursor < levels.length && levels[cursor].tick < until) {
      const observation = levels[cursor++]
      const { tick, seaLevel } = observation
      if (tick > frame.tick && (height > seaLevel) !== (height > rows[rows.length - 1].seaLevel)) {
        rows.push(observation)
      }
    }
    return rows
  })
}

type HistorySource = Pick<Snapshot, 'tick' | 'history' | 'coastline' | 'events'> & { map: WorldMap }

/** Resolve one fixed location against past coastlines, including abandoned homes. */
export function historyAt(state: HistorySource, cellId: number) {
  const cell = state.map.cells[cellId]
  if (!cell) return []
  const events = new Map(state.events.map(event => [event.id, event]))
  return framesAt(state, cell.height).map(frame => {
    const link = frame.links.find(link => link.path.includes(cellId) || link.span.includes(cellId)
      || link.detour?.includes(cellId))
    const bypass = link?.detour?.includes(cellId) && !link.path.includes(cellId) ? link.detour : undefined
    const path = bypass ?? link?.path ?? frame.communities.find(group => group.trail.includes(cellId))?.trail ?? []
    const eventId = frame.events.find(id => events.get(id)?.cellId === cellId) ?? frame.events.find(id => {
      const event = events.get(id)
      return link && event?.participants.length === 2
        && event.participants.includes(link.from) && event.participants.includes(link.to)
        && (link.path.includes(event.cellId) || link.span.includes(event.cellId) || link.detour?.includes(event.cellId))
    })
    return {
      tick: frame.tick, cellId, eventId, seaLevel: frame.seaLevel, dry: cell.height > frame.seaLevel, path,
      buildings: frame.communities.flatMap(group => buildingsAt(group, cellId)),
      connection: bypass ? 'trail' as const : link?.mode,
    }
  })
}
