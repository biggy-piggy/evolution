import type { StoryEvent } from './protocol'

type Moment = Pick<StoryEvent, 'kind' | 'participants' | 'cellId' | 'title' | 'reason'>

export interface Chronicle {
  readonly events: readonly StoryEvent[]
  record(moment: Moment, causes?: readonly string[]): void
}

export function chronicle(tick: number, history: readonly StoryEvent[]): Chronicle {
  let events = history
  return {
    get events() { return events },
    record(moment, causes = []) {
      const id = [moment.kind, ...moment.participants].join(':')
      if (events.some(event => event.id === id)) return
      const causeIds = events.filter(event => causes.includes(event.kind)
        && (event.participants.length === 0 || event.participants.some(tribe => moment.participants.includes(tribe))))
        .map(event => event.id)
      events = [...events, { ...moment, id, tick, causeIds }]
    },
  }
}
