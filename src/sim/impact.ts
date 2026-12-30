import type { Cell, TribeId, WorldMap } from '../world/types'
import type { Automation, Connection, Crisis } from './protocol'
import { isBlocked, isDry, route } from './route'
import { capturedRoute } from './cityPower'
import { atWar, floodedAt } from './crisisSite'

export interface DisruptedMap extends WorldMap {
  hazards?: ReadonlySet<number>
  disruptions?: readonly Crisis[]
  wars?: readonly Crisis[]
  floodedHomes?: readonly { tribeId: TribeId; home: number }[]
  lockdown?: Automation
  ferryCell?: number
}

function active(crisis: Crisis) {
  return crisis.phase === 'impact' || crisis.phase === 'recovery'
    || (crisis.phase === 'trace' && crisis.kind === 'plantAccident')
}

// Overlay the current season. The next season must never inherit damaged yields.
export function affectedMap(base: WorldMap, crises: readonly Crisis[], automation: Automation | undefined,
  tick: number, ferryCell?: number, floodedHomes?: DisruptedMap['floodedHomes']): DisruptedMap {
  const lockdown = automation?.uprising && automation.blackout.length ? automation : undefined
  if (!lockdown && !floodedHomes?.length && !crises.some(active)) return base
  const wars = crises.filter(c => c.kind === 'war' && active(c))
  const hazards = new Set<number>()
  let cells: Cell[] | undefined
  for (const crisis of crises) {
    if (!active(crisis) || crisis.kind === 'war') continue
    const fraction = Math.max(0, Math.min(1, (tick - crisis.startedAt) / Math.max(1, crisis.until - crisis.startedAt)))
    const yieldFactor = crisis.phase === 'recovery' ? 0.25 + 0.7 * fraction : 0.1
    cells ??= base.cells.slice()
    for (const id of crisis.cells) {
      hazards.add(id)
      const cell = cells[id]
      const food = Math.min(cell.food, base.cells[id].food * yieldFactor)
      cells[id] = { ...cell, food, freshWater: crisis.kind !== 'plantAccident' && cell.freshWater }
    }
  }
  return { ...base, cells: cells ?? base.cells, hazards, disruptions: crises.filter(active), wars, lockdown, ferryCell, floodedHomes }
}

// Returning families must be able to walk home before the market reopens.
export function tradeSuspended(map: Pick<DisruptedMap, 'wars' | 'floodedHomes'>,
  from: TribeId, first: number, to: TribeId, second: number) {
  return floodedAt(map.floodedHomes, from, first) || floodedAt(map.floodedHomes, to, second)
    || map.wars?.some(crisis => atWar(crisis, from, first, to, second))
}

export function obstructed(map: DisruptedMap, link: Connection) {
  const { hazards } = map
  return !!hazards?.size && link.path.some(id => hazards.has(id))
}

// The structure remains visible while its deck is closed. A ferry uses both
// landings, so it cannot bypass an evacuation zone or a regional embargo.
export function accessTo(map: DisruptedMap, link: Connection, forecast = map, onDetour = false): Connection {
  const { lockdown } = map
  const embargo = tradeSuspended(map, link.from, link.path[0], link.to, link.path.at(-1)!)
  const unsafe = obstructed(map, link) || embargo
  const captured = lockdown && link.mode !== 'ferry' && link.mode !== 'trail' && capturedRoute(lockdown, link)
  const ferry = captured && !unsafe && link.mode === 'bridge' && lockdown.response === 'ferry'
    && map.ferryCell !== undefined && link.span.includes(map.ferryCell)
    && link.span.length > 2 && link.span.slice(1, -1).every(id => map.cells[id].height <= map.seaLevel)
  let detour: readonly number[] | undefined
  if (link.mode === 'road' && !embargo && !captured && (unsafe || onDetour)) {
    // Let a caravan finish its journey even when the main road reopens.
    const land = onDetour ? map : forecast
    if (link.detour?.every(id => isDry(land, id) && !isBlocked(map, id))) {
      detour = link.detour
    } else if (unsafe && !isBlocked(map, link.path[0])) {
      const trail = route(forecast, link.path[0], link.path.at(-1)!, false)
      if (trail && trail.length <= 44) detour = trail
    }
  }
  if (Boolean(link.closed) === Boolean(unsafe || captured) && Boolean(link.ferryActive) === Boolean(ferry)
    && detour === link.detour) return link
  const { closed, ferryActive, detour: previous, ...open } = link
  return { ...open, ...(unsafe || captured ? { closed: true } : {}), ...(ferry && { ferryActive: true }), ...(detour && { detour }) }
}
