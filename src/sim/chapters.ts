import type { Snapshot, StoryEvent } from './protocol'

const chapterLimit = 3
const endings = new Set(['automation-peace', 'automation-ferry', 'automation-restored', 'automation-isolated'])
const milestones = new Set([
  'bridge', 'merge', 'peace', 'rescue', 'resettled', 'restored', 'shelter',
])

function significance({ kind }: StoryEvent): number {
  if (milestones.has(kind)) return 2
  if (kind.startsWith('automation-') || kind.startsWith('learn-') || kind.startsWith('build-')
    || kind === 'warning' || kind === 'trade-loss') return 0
  return 1
}

function causesOf(event: StoryEvent, events: ReadonlyMap<string, StoryEvent>): ReadonlySet<string> {
  const causes = new Set<string>()
  const queue = [...event.causeIds]
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i]
    if (causes.has(id) || id === event.id) continue
    causes.add(id)
    const cause = events.get(id)
    if (cause) queue.push(...cause.causeIds)
  }
  return causes
}

export function chapters(snapshot: Snapshot): StoryEvent[] {
  const events = new Map(snapshot.events.filter(event => event.tick <= snapshot.tick).map(event => [event.id, event]))
  const archived = new Set<string>()
  for (const frames of [snapshot.history, snapshot.coastline]) {
    for (const frame of frames ?? []) {
      for (const id of frame.events) {
        if (events.get(id)?.tick === frame.tick) archived.add(id)
      }
    }
  }
  const candidates = [...events.values()].filter(event => event.kind !== 'finished'
    && event.participants.length > 0 && Number.isSafeInteger(event.cellId) && event.cellId >= 0
    && archived.has(event.id)).sort((a, b) => a.tick - b.tick)

  const finished = snapshot.events.find(event => event.kind === 'finished' && event.tick === snapshot.tick)
  const finalCauses = candidates.filter(event => finished?.causeIds.includes(event.id))
  const outcomes = candidates.filter(event => event.tick === snapshot.tick && endings.has(event.kind))
  const outcome = outcomes.find(event => event.id === snapshot.automation?.eventId || finished?.causeIds.includes(event.id))
    ?? outcomes.at(-1)

  // The rescue and crossing that enabled the ferry may be several events back.
  const byId = new Map(candidates.map(event => [event.id, event]))
  const ferryCauses = outcome?.kind === 'automation-ferry' ? [...causesOf(outcome, events)]
    .map(id => byId.get(id)).filter(event => event !== undefined) : []
  const crossing = ferryCauses.find(event => event.kind === 'bridge')
    ?? finalCauses.find(event => event.kind === 'bridge')
  const rescue = ferryCauses.find(event => event.kind === 'rescue')
    ?? ferryCauses.find(event => event.kind === 'lights')
  const preferred = new Set([outcome, crossing, rescue, ...finalCauses].filter(event => event !== undefined))
  const selected = [...preferred].slice(0, chapterLimit)

  const customs = new Set(snapshot.communities.flatMap(group =>
    group.memory?.beliefs.map(belief => belief.sourceEventId) ?? []))
  // Count different kinds of recorded consequences so recurring reports cannot dominate.
  const effects = new Map<string, Set<string>>()
  for (const event of candidates) {
    if (!significance(event)) continue
    for (const id of event.causeIds) {
      const kinds = effects.get(id) ?? new Set<string>()
      kinds.add(event.kind)
      effects.set(id, kinds)
    }
  }

  while (selected.length < Math.min(chapterLimit, candidates.length)) {
    const ranked = candidates.filter(event => !selected.includes(event)).map(event => ({
      event,
      repeats: Number(selected.some(other => other.kind === event.kind ||
        (other.kind.startsWith('automation-') && event.kind.startsWith('automation-')))),
      remembered: Number(customs.has(event.id)),
      impact: significance(event),
      distance: Math.min(...selected.map(other => Math.abs(other.tick - event.tick))),
      effects: effects.get(event.id)?.size ?? 0,
    }))
    ranked.sort((a, b) => a.repeats - b.repeats || b.remembered - a.remembered || b.impact - a.impact
      || b.effects - a.effects || b.distance - a.distance)
    selected.push(ranked[0].event)
  }

  return candidates.filter(event => selected.includes(event))
}
