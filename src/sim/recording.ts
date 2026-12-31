import type { SimState } from './engine'
import { describeCommunity } from './history'
import type { Community, Snapshot } from './protocol'

type Surroundings = Pick<Snapshot, 'weather' | 'links' | 'crises' | 'automation'>

// Each tick stores the continuously varying numbers. Routes, buildings, weather
// networks etc. are sent only on change. Never retain the engine or a nested archive.
export interface RecordedTick extends Surroundings {
  tick: number
  values: number[] // sea level, ice, then food, progress, endurance, adaptation per community
  groups?: [number, Community][]
}

// View records contain only primitives, arrays and plain objects. Simulation
// updates may allocate identical objects, especially links and local weather.
function same(left: unknown, right: unknown): boolean {
  if (left === right) return true
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false
  const a = left as Record<string, unknown>, b = right as Record<string, unknown>
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && same(a[key], b[key]))
}

function unchanged(group: Community, previous: Community) {
  const { food, progress, society } = group
  return same(group, {
    ...describeCommunity(previous), food, progress,
    ...(previous.society && society && {
      society: { ...previous.society, adaptation: society.adaptation, endurance: society.endurance },
    }),
  })
}

export function recordTick(state: SimState, previous?: SimState): RecordedTick {
  const { tick, seaLevel, weather, links, crises, automation } = state
  const row: RecordedTick = { tick, values: [seaLevel, weather?.ice ?? 0] }
  for (const [index, group] of state.communities.entries()) {
    row.values.push(group.food, group.progress, group.society?.endurance ?? 0, group.society?.adaptation ?? 0)
    const view = describeCommunity(group)
    const prior = previous?.communities[index]
    if (!prior || !unchanged(view, prior)) (row.groups ??= []).push([index, view])
  }
  if (weather?.regions !== previous?.weather?.regions || weather?.rivers !== previous?.weather?.rivers
    || weather?.outlets !== previous?.weather?.outlets) row.weather = weather
  if (!same(links, previous?.links)) row.links = links
  if (!same(crises, previous?.crises)) row.crises = crises
  if (!same(automation, previous?.automation)) row.automation = automation
  return row
}

function through<T extends { tick: number }>(list: readonly T[], tick: number) {
  let lo = 0, hi = list.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (list[mid].tick <= tick) lo = mid + 1
    else hi = mid
  }
  return lo === list.length ? list : list.slice(0, lo)
}

interface Frame extends Surroundings {
  groups: readonly Community[]
  values: readonly number[]
}

/** Index immutable records once as packets arrive. A seek never runs the engine. */
export class Replay {
  private frames: Frame[] = []
  firstTick?: number

  append(rows: readonly RecordedTick[]) {
    for (const row of rows) {
      this.firstTick ??= row.tick
      const last = this.frames.at(-1)
      let groups = last?.groups ?? []
      if (row.groups) {
        const updated = groups.slice()
        for (const [index, group] of row.groups) updated[index] = group
        groups = updated
      }
      this.frames.push({
        groups, values: row.values, weather: row.weather ?? last?.weather, links: row.links ?? last?.links,
        crises: 'crises' in row ? row.crises : last?.crises,
        automation: 'automation' in row ? row.automation : last?.automation,
      })
    }
  }

  at(tick: number, live: Snapshot): Snapshot {
    if (tick >= live.tick) return live
    const events = through(live.events, tick)
    const history = live.history && through(live.history, tick)
    const coast = live.coastline && through(live.coastline, tick)
    const coastline = coast?.length ? coast : undefined
    const frame = this.firstTick !== undefined && this.frames[tick - this.firstTick]
    if (!frame) {
      // Older versions only captured milestones and changes of shoreline.
      const main = history?.at(-1)
      const shore = coastline?.at(-1)
      const last = shore && (!main || shore.tick > main.tick) ? shore : main
      if (!last) throw new RangeError('Нет записи для этого момента')
      return { ...last, tick, events, history, coastline }
    }
    const { values, groups, weather, links, crises, automation } = frame
    const communities = groups.map((group, i) => {
      const offset = 2 + i * 4
      const { society } = group
      return {
        ...group, food: values[offset], progress: values[offset + 1],
        ...(society && { society: { ...society, endurance: values[offset + 2], adaptation: values[offset + 3] } }),
      }
    })
    return {
      tick, events, communities, seaLevel: values[0],
      ...(weather && { weather: { ...weather, ice: values[1] }, links, history, coastline }),
      ...(crises && { crises }), ...(automation && { automation }),
    }
  }
}
