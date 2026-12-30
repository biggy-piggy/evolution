import type { TribeId } from '../world/types'
import { crossingBelief, shareBeliefs, splitBeliefs } from './beliefs'
import type { SimState } from './engine'
import type { Chronicle } from './events'
import type { StoryEvent } from './protocol'
import { isBlocked, isDry } from './route'
import type { Settlement } from './settlements'

export function offersShelter(spareFood: number, trust: number, hospitality: boolean): boolean {
  return spareFood > 0 && (trust > 0 || (hospitality && trust >= 0))
}

export function trustBetween(host: Settlement, guest: Settlement): number {
  return host.memory?.relations.find(relation => relation.tribeId === guest.tribeId)?.trust
    ?? Number(host.trust.includes(guest.tribeId))
}

export function welcomes(host: Settlement, guest: Settlement): boolean {
  return offersShelter(host.food - host.population * 0.85, trustBetween(host, guest),
    host.memory?.beliefs.some(belief => belief.hospitality) ?? false)
}

function remembered(group: Settlement, other: TribeId, event: StoryEvent, change: 1 | -1): Settlement {
  const relations = group.memory?.relations ?? []
  const old = relations.find(relation => relation.tribeId === other)
  const priorTrust = old?.trust ?? (change === 1 ? 0 : Number(group.trust.includes(other)))
  const trust = Math.max(-2, Math.min(2, priorTrust + change))
  if (trust === priorTrust) return group
  return { ...group, memory: {
    beliefs: [], ...group.memory,
    relations: [...relations.filter(relation => relation.tribeId !== other),
      { tribeId: other, trust, sourceEventId: event.id, reason: event.reason }],
  } }
}

const moodDuration = 180

function feel(group: Settlement, mood: string, reason: string, tick: number): Settlement {
  return { ...group, mood, memory: { relations: [], beliefs: [], ...group.memory,
    moodUntil: tick + moodDuration, moodReason: reason } }
}

function react(group: Settlement, mood: 'Гнев' | 'Надежда' | 'Воодушевление', event: StoryEvent, tick: number): Settlement {
  if (!group.population || group.mood === 'Скорбь') return group
  if (group.food < group.population * 0.5 && (mood !== 'Надежда' || group.mood === 'Тревога')) return group
  if (mood !== 'Надежда' && group.mood === 'Надежда' && (group.memory?.moodUntil ?? 0) > tick) return group
  if (mood === 'Воодушевление' && group.mood === 'Гнев') return group
  return feel(group, mood, event.reason, tick)
}

function clearMood(group: Settlement, mood = group.mood): Settlement {
  if (!group.memory) return group
  const { moodUntil: _, moodReason: __, ...memory } = group.memory
  return { ...group, mood, memory }
}

function advanceMood(before: Settlement | undefined, group: Settlement, tick: number): Settlement {
  if (!before || !group.population) return group
  const { memory, mood } = group
  const until = memory?.moodUntil
  if (before.mood === 'Скорбь' && mood !== 'Скорбь' && (before.memory?.moodUntil ?? 0) > tick) {
    return { ...group, mood: before.mood, memory: {
      relations: [], beliefs: [], ...memory, moodUntil: before.memory?.moodUntil, moodReason: before.memory?.moodReason,
    } }
  }
  const triggered = (mood === 'Скорбь' && (mood !== before.mood || group.population < before.population))
    || (mood === 'Тревога' && (mood !== before.mood || group.task !== before.task))
    || (mood === 'Надежда' && mood !== before.mood)
  if (triggered) return feel(group, mood, group.reason, tick)
  if (until === undefined) return group
  if (before.mood !== mood && before.memory?.moodUntil === until && before.memory.moodReason === memory?.moodReason) {
    return clearMood(group)
  }
  if (until > tick) return group
  if (mood === 'Тревога' && group.food < group.population * 0.5) return feel(group, mood, group.reason, tick)
  return clearMood(group, 'Спокойствие')
}

function samePair(event: StoryEvent, left: TribeId, right: TribeId): boolean {
  return event.participants.length === 2 && event.participants.includes(left) && event.participants.includes(right)
}

function shareCrisisShelter(groups: Settlement[], next: SimState, log: Chronicle): void {
  for (const crisis of next.crises ?? []) {
    if (crisis.phase !== 'impact' && crisis.phase !== 'recovery') continue
    const index = groups.findIndex(group => group.tribeId === crisis.tribeId && group.population > 0)
    const guest = groups[index]
    if (!guest || guest.nextCellId !== null || guest.food >= guest.population * 0.85
      || (guest.task !== 'refuge' && crisis.refuge !== guest.cellId)
      || !isDry(next.map, guest.cellId) || isBlocked(next.map, guest.cellId)
      || crisis.cells.includes(guest.cellId)) continue
    // D2 confirms the planned host and provisions on the tick after arrival.
    if (next.risks?.sheltered?.some(entry => entry.tribeId === guest.tribeId
      && entry.host !== undefined && entry.site === guest.cellId && !entry.arrived)) continue
    const hosts = groups.filter(host => host !== guest && host.population > 0 && host.nextCellId === null
      && host.cellId === guest.cellId && host.food > host.population * 0.85)
    if (!hosts.length || log.events.some(event => (event.kind === 'shelter' || event.kind === 'rescue')
      && event.participants[0] === guest.tribeId && (event.causeIds.includes(crisis.eventId)
        || log.events.some(cause => event.causeIds.includes(cause.id) && cause.causeIds.includes(crisis.eventId))))) continue
    const host = hosts.find(candidate => welcomes(candidate, guest))
    if (!host) {
      for (const candidate of hosts) {
        if (log.events.some(event => event.kind === 'shelter-refusal' && event.causeIds.includes(crisis.eventId)
          && samePair(event, guest.tribeId, candidate.tribeId))) continue
        const event = log.occur({
          kind: 'shelter-refusal', participants: [guest.tribeId, candidate.tribeId], cellId: guest.cellId,
          title: 'В приюте отказали', reason: 'Соседи сохранили запасы для своей общины.',
        }, [crisis.eventId])
        groups[index] = react(remembered(groups[index], candidate.tribeId, event, -1), 'Гнев', event, next.tick)
      }
      continue
    }
    const amount = Math.min(guest.population * 0.85 - guest.food, host.food - host.population * 0.85)
    const hospitality = host.memory?.beliefs.find(belief => belief.hospitality)
    const relation = host.memory?.relations.find(relation => relation.tribeId === guest.tribeId)
    const trusted = trustBetween(host, guest) > 0
    const reason = trusted ? 'Соседи вспомнили прежнюю помощь и поделились запасами.'
      : 'Обычай велит давать приют. Соседи поделились запасами с пострадавшими.'
    const source = trusted ? relation?.sourceEventId : hospitality?.sourceEventId
    const event = log.occur({
      kind: 'shelter', participants: [guest.tribeId, host.tribeId], cellId: guest.cellId, title: 'Приют после бедствия', reason,
    }, source ? [crisis.eventId, source] : [crisis.eventId])
    groups[index] = react(remembered({ ...guest, food: guest.food + amount }, host.tribeId, event, 1),
      'Надежда', event, next.tick)
    groups[groups.indexOf(host)] = react(remembered({ ...host, food: host.food - amount }, guest.tribeId, event, 1),
      'Воодушевление', event, next.tick)
  }
}

function rescueAcrossWater(groups: Settlement[], previous: SimState, next: SimState, log: Chronicle): void {
  const rising = next.seaLevel > previous.seaLevel
  for (const link of next.links ?? []) {
    if (link.mode !== 'ferry' || link.closed || link.span.length < 3) continue
    const from = link.path[0]
    const to = link.path.at(-1)
    if (from === undefined || to === undefined) continue
    const matches = (event: StoryEvent) => {
      const homes = event.trade?.homes ?? event.homes
      if (!homes) return samePair(event, link.from, link.to)
        && townIndex(groups, link.from) !== -1 && townIndex(groups, link.to) !== -1
      const [first, second] = event.participants
      return (first === link.from && homes[0] === from && second === link.to && homes[1] === to)
        || (first === link.to && homes[0] === to && second === link.from && homes[1] === from)
    }
    const lights = log.events.find(event => event.kind === 'lights' && matches(event))
    if (lights && (next.tick - lights.tick < (link.span.length - 1) * 12
      || log.events.some(event => event.kind === 'rescue' && event.causeIds.includes(lights.id)))) continue
    if (!lights && !rising) continue
    const crossing = log.events.find(event => event.kind === 'crossing' && matches(event))
    if (!crossing || !link.span.includes(crossing.cellId) || isDry(next.map, crossing.cellId)) continue
    const trade = log.events.find(event => event.kind === 'land-trade' && matches(event))
    if (!trade) continue
    const ends = [groups[townIndex(groups, link.from, from)], groups[townIndex(groups, link.to, to)]]
    const [left, right] = ends
    if (!left || !right || ends.some(group => !group?.population || !group.society?.skills.includes('boats')
      || !group.society.skills.includes('fire')) || link.path.some(id => isBlocked(next.map, id))) continue
    const spare = (group: Settlement) => (group.food - group.population * 0.85) / group.population
    const choices = spare(right) > spare(left) ? [right, left] : [left, right]
    const host = lights ? ends.find(group => group.tribeId === lights.participants[0]
      && (lights.homes === undefined || group.home === lights.homes[0]))
      : choices.find(group => welcomes(group, group === left ? right : left))
    if (!host) continue
    const guest = host === left ? right : left
    const landing = host === left ? link.span[0] : link.span.at(-1)!
    const food = Math.min(4, host.food - host.population * 0.85)
    if (food <= 0 || !isDry(next.map, landing)) continue
    if (!lights) {
      launchRelief(host, guest, landing, crossing, trade, log)
      continue
    }
    const redirected = lights.cellId === landing ? '' : 'Огни перенесли выше, когда вода залила первую высадку. '
    const reason = redirected + 'Лодки доставили людей с отрезанного берега к огням. На причале с ними поделились припасами.'
    log.occur({ kind: 'rescue', participants: [guest.tribeId, host.tribeId], cellId: landing,
      homes: [guest.home, host.home], title: 'Спасение на затопленной переправе', reason }, [...lights.causeIds, lights.id])
    groups[groups.indexOf(host)] = { ...host, food: host.food - food }
    groups[groups.indexOf(guest)] = { ...guest, food: guest.food + food }
  }
}

function launchRelief(
  host: Settlement, guest: Settlement, landing: number, crossing: StoryEvent, trade: StoryEvent, log: Chronicle,
): void {
  const participants = [host.tribeId, guest.tribeId]
  const flood = log.events.find(event => event.kind === 'flood' && event.causeIds.includes(crossing.id))
    ?? log.occur({ kind: 'flood', participants, cellId: crossing.cellId, title: 'Вода закрыла переправу',
      reason: 'Подъём моря затопил тропу, по которой ходили торговцы.' }, [crossing.id, trade.id])
  log.occur({ kind: 'lights', participants, homes: [host.home, guest.home], cellId: landing, title: 'Огни на берегу',
    reason: 'На доступном берегу зажгли огни, и лодки вышли к людям по новому проливу.' }, [flood.id, trade.id])
}

function townIndex(groups: readonly Settlement[], tribeId: TribeId, home?: number): number {
  const index = groups.findIndex(group => group.tribeId === tribeId && (home === undefined || group.home === home))
  if (home === undefined && groups.some((group, candidate) => candidate !== index && group.tribeId === tribeId)) return -1
  return index
}

function previousTown(group: Settlement, previous: SimState, next: SimState): Settlement | undefined {
  const key = group.development?.tradeKey
  if (key !== undefined) {
    const found = previous.communities.find(candidate => candidate.tribeId === group.tribeId
      && candidate.development?.tradeKey === key)
    if (found) return found
  }
  const byHome = townIndex(previous.communities, group.tribeId, group.home)
  if (byHome !== -1) return previous.communities[byHome]
  if (townIndex(next.communities, group.tribeId) === -1) return undefined
  return previous.communities[townIndex(previous.communities, group.tribeId)]
}

export function updateSocieties(previous: SimState, next: SimState, log: Chronicle): readonly Settlement[] {
  const groups = next.communities.map(group =>
    advanceMood(previousTown(group, previous, next), group, next.tick))
  if (next.geography) rescueAcrossWater(groups, previous, next, log)
  for (const event of log.events.slice(previous.events.length)) {
    const { kind } = event
    if (kind === 'resettled') {
      const moved = townIndex(groups, event.participants[0], event.cellId)
      if (moved !== -1) groups[moved] = react(splitBeliefs(groups[moved]), 'Надежда', event, next.tick)
      continue
    }
    const trading = kind === 'land-trade' || kind === 'trade'
    if (!trading && kind !== 'trade-loss' && kind !== 'joint-trade' && kind !== 'rescue' && kind !== 'exchange'
      && kind !== 'merge' && kind !== 'refusal') continue
    const [first, second] = event.participants
    const homes = event.trade?.homes ?? event.homes
    const firstGroup = townIndex(groups, first, homes?.[0])
    const secondGroup = townIndex(groups, second, homes?.[1])
    if (firstGroup === -1 || secondGroup === -1 || firstGroup === secondGroup) continue
    if (kind === 'trade-loss') {
      const sender = event.trade?.sender
        ?? (event.cellId === groups[firstGroup].home ? 0 : event.cellId === groups[secondGroup].home ? 1 : undefined)
      if (sender === undefined) continue
      const recipient = sender === 0 ? secondGroup : firstGroup
      groups[recipient] = react(groups[recipient], 'Гнев', event, next.tick)
      continue
    }
    if (kind === 'joint-trade') {
      groups[firstGroup] = react(groups[firstGroup], 'Воодушевление', event, next.tick)
      groups[secondGroup] = react(groups[secondGroup], 'Воодушевление', event, next.tick)
      continue
    }
    if (kind === 'refusal') {
      groups[firstGroup] = remembered(groups[firstGroup], second, event, -1)
      continue
    }
    groups[firstGroup] = remembered(groups[firstGroup], second, event, 1)
    groups[secondGroup] = remembered(groups[secondGroup], first, event, 1)
    if (trading || kind === 'exchange') {
      groups[firstGroup] = react(groups[firstGroup], 'Воодушевление', event, next.tick)
      if (trading) groups[secondGroup] = react(groups[secondGroup], 'Воодушевление', event, next.tick)
    }
    if (kind === 'rescue') {
      groups[firstGroup] = react(groups[firstGroup], 'Надежда', event, next.tick)
      groups[secondGroup] = react(groups[secondGroup], 'Воодушевление', event, next.tick)
      if (log.events.some(cause => cause.kind === 'lights' && event.causeIds.includes(cause.id))) {
        const belief = crossingBelief(event)
        groups[firstGroup] = shareBeliefs(groups[firstGroup], [belief])
        groups[secondGroup] = shareBeliefs(groups[secondGroup], [belief])
      } else if (groups[firstGroup].cellId === event.cellId && groups[secondGroup].cellId === event.cellId) {
        groups[secondGroup] = shareBeliefs(groups[secondGroup], groups[firstGroup].memory?.beliefs ?? [])
      }
    }
    if (kind === 'merge') {
      groups[secondGroup] = react(shareBeliefs(groups[secondGroup], groups[firstGroup].memory?.beliefs ?? []),
        'Надежда', event, next.tick)
    }
  }

  shareCrisisShelter(groups, next, log)
  return groups
}
