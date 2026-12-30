import type { StoryEvent } from './protocol'

type Moment = Pick<StoryEvent, 'kind' | 'participants' | 'cellId' | 'title' | 'reason' | 'trade' | 'homes'>

export interface Chronicle {
  readonly events: readonly StoryEvent[]
  occur(moment: Moment, causeIds?: readonly string[]): StoryEvent
  record(moment: Moment, causes?: readonly string[]): void
}

export function chronicle(tick: number, history: readonly StoryEvent[]): Chronicle {
  let events = history
  function eventId(base: string, moment: Moment) {
    const homes = moment.trade?.homes ?? moment.homes
    if (!homes) return base
    // Keep established references to the first route. Distinct towns can
    // subsequently trade under the same pair of tribal names.
    const first = events.find(event => event.id === base)
    const prior = first?.trade?.homes ?? first?.homes
    return prior && (prior[0] !== homes[0] || prior[1] !== homes[1]) ? `${base}:${homes[0]}:${homes[1]}` : base
  }
  return {
    get events() { return events },
    occur(moment, causes = []) {
      const id = eventId([moment.kind, ...moment.participants, moment.cellId, tick].join(':'), moment)
      const previous = events.find(event => event.id === id)
      if (previous) return previous
      const causeIds = [...new Set(causes)].filter(cause => events.some(event => event.id === cause))
      const event = { ...moment, id, tick, causeIds }
      events = [...events, event]
      return event
    },
    record(moment, causes = []) {
      const id = eventId([moment.kind, ...moment.participants].join(':'), moment)
      if (events.some(event => event.id === id)) return
      const causeIds = events.filter(event => causes.includes(event.kind)
        && (event.participants.length === 0 || event.participants.some(tribe => moment.participants.includes(tribe))))
        .map(event => event.id)
      events = [...events, { ...moment, id, tick, causeIds }]
    },
  }
}
