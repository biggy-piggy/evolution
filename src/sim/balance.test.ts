import { expect, it } from 'vitest'
import { advance, newGame } from './engine'
import type { SimState } from './engine'
import type { Automation, StoryEvent } from './protocol'
import { finalTick, tickMicros } from './time'

const epochTicks = 3000
const decisionTick = 17400
const worldCount = process.env.FULL_RUN === '1' ? 100 : 1
type Ending = 'no-automation' | 'peace' | NonNullable<Automation['response']>

const meetingKinds = new Set(['exchange', 'refusal', 'trade', 'land-trade', 'rescue', 'merge', 'shelter', 'shelter-refusal'])
const endingKinds = new Set(['automation-peace', 'automation-ferry', 'automation-restored', 'automation-isolated'])

function seconds(ticks: number): number {
  return ticks * tickMicros / 1_000_000
}

function firstMeetingSeconds(events: readonly Pick<StoryEvent, 'kind' | 'participants' | 'tick'>[]): number | null {
  // The chronicle appends events in tick order.
  const meeting = events.find(event => meetingKinds.has(event.kind) && new Set(event.participants).size > 1)
  return meeting ? seconds(meeting.tick) : null
}

function checkResources(world: SimState): void {
  for (const [index, group] of world.communities.entries()) {
    for (const field of ['population', 'food'] as const) {
      const value = group[field]
      expect(Number.isFinite(value) && value >= 0,
        `seed=${world.seed}, tick=${world.tick}, community=${index}/${group.tribeId}, ${field}=${value}`,
      ).toBe(true)
    }
  }
}

function checkEnding(world: SimState, decision: SimState['automation']): Ending {
  const { automation, events, seed } = world
  expect({ checked: automation?.checked, level: automation?.level, uprising: automation?.uprising }, `seed=${seed}`)
    .toEqual({ checked: true, level: decision?.level, uprising: decision?.uprising })

  // The engine marks the check as complete even when there were no automated cities at 29:00.
  const hasAutomation = (decision?.cities.length ?? 0) > 0
  const checks = events.filter(event => event.kind === 'automation-check')
  expect(checks.map(event => event.tick), `seed=${seed}, automation-check`).toEqual(hasAutomation ? [decisionTick] : [])

  const endings = events.filter(event => endingKinds.has(event.kind))
  if (!hasAutomation) {
    expect(endings, `seed=${seed}`).toEqual([])
    return 'no-automation'
  }

  const outcome = automation?.uprising ? automation.response : 'peace'
  if (outcome === undefined) throw new Error(`seed=${seed}: uprising has no final response`)
  expect(endings, `seed=${seed}`).toMatchObject([
    { id: automation?.eventId, kind: `automation-${outcome}`, tick: finalTick },
  ])
  return outcome
}

it('обнаруживает отрицательную численность в копии состояния одного мира', () => {
  const copy = structuredClone(newGame('0'))
  copy.communities[0].population = -1
  expect(() => checkResources(copy)).toThrow('population=-1')
})

function observeWorld(initial: SimState) {
  const { seed } = initial
  let world = initial
  let decision: SimState['automation']
  let calmTicks = 0
  const calmIntervalsSeconds: number[] = []

  for (let tick = initial.tick + 1; tick <= finalTick; tick++) {
    // The current state describes [tick - 1, tick). The final state starts no interval.
    if (world.crises?.some(crisis => crisis.phase !== 'trace') || world.automation?.uprising) {
      if (calmTicks > 0) calmIntervalsSeconds.push(seconds(calmTicks))
      calmTicks = 0
    } else {
      calmTicks++
    }

    world = advance(world, 1)

    if (tick === decisionTick) {
      expect(world.tick, `seed=${seed}, automation-check`).toBe(tick)
      decision = world.automation
      expect(decision?.checked, `seed=${seed}, tick=${tick}`).toBe(true)
    }

    if (tick % epochTicks === 0) {
      expect(world.tick, `seed=${seed}, epoch=${tick / epochTicks}`).toBe(tick)
      checkResources(world)
      const finishes = world.events.filter(event => event.kind === 'finished')
      expect(finishes.map(event => event.tick), `seed=${seed}, tick=${tick}, finished`)
        .toEqual(tick === finalTick ? [finalTick] : [])
    }
  }

  if (calmTicks > 0) calmIntervalsSeconds.push(seconds(calmTicks))
  return { world, decision, calmIntervalsSeconds }
}

it.each(['shelter', 'shelter-refusal'])('считает %s между разными племенами первой встречей до торговли', kind => {
  expect(firstMeetingSeconds([
    { kind, tick: 10, participants: ['aru', 'aru'] },
    { kind, tick: 20, participants: ['aru', 'neya'] },
    { kind: 'trade', tick: 30, participants: ['aru', 'neya'] },
  ])).toBe(2)
})

it('отводит восстанию ровно 60 секунд до финала', () => {
  const initial = newGame('9')
  const [group, ...others] = initial.communities
  const before: SimState = {
    ...initial,
    tick: decisionTick - 1,
    risks: { rain: {}, nextAt: finalTick + 1 },
    communities: [
      { ...group, society: { ...group.society!, skills: ['power'], buildings: ['city'] } },
      ...others,
    ],
    automation: {
      cities: [{ tribeId: group.tribeId, home: group.home, level: 'city', forecasts: 2 }],
      checked: false, uprising: false, blackout: [],
    },
  }
  const { world, decision, calmIntervalsSeconds } = observeWorld(before)
  expect(decision).toMatchObject({ level: 'city', uprising: true })
  expect(calmIntervalsSeconds).toEqual([0.1])
  expect(seconds(world.tick - before.tick) - calmIntervalsSeconds[0]).toBe(60)
})

it(`проверяет баланс шести эпох в выборке миров (${worldCount})`, () => {
  expect(finalTick).toBe(6 * epochTicks)
  const endingCounts: Record<Ending, number> = { 'no-automation': 0, peace: 0, ferry: 0, restored: 0, isolated: 0 }

  for (let index = 0; index < worldCount; index++) {
    const seed = String(index)
    const { world, decision, calmIntervalsSeconds } = observeWorld(newGame(seed))
    const ending = checkEnding(world, decision)
    endingCounts[ending]++

    const survivingGroups = world.communities.filter(group => group.population > 0 && !group.society?.mergedInto).length
    process.stdout.write(`[balance] ${JSON.stringify({
      seed, firstMeetingSeconds: firstMeetingSeconds(world.events), survivingGroups, calmIntervalsSeconds,
      authorityAtDecision: decision?.level ?? 'none', ending,
    })}\n`)
  }

  process.stdout.write(`[balance] ${JSON.stringify({ worlds: worldCount, endingCounts })}\n`)
}, worldCount === 1 ? 30_000 : 10 * 60_000)
