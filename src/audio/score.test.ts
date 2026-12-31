import { describe, expect, it } from 'vitest'
import type { Snapshot } from '../sim/protocol'
import { localMix } from './mixer'
import { createScore } from './score'

function view(...kinds: string[]): Snapshot {
  return {
    communities: [], tick: kinds.length, seaLevel: 0,
    events: kinds.map((kind, tick) => ({
      id: String(tick), kind, tick, cellId: 0, participants: [], title: '', reason: '', causeIds: [],
    })),
  }
}

describe('live event sound', () => {
  it('skips restored events and advances past muted and archived time without a backlog', () => {
    const score = createScore()
    const old = view('lights', 'rescue')
    expect(score(1, old, true, 0)).toBeUndefined()
    const more = view('lights', 'rescue', 'flood')
    expect(score(1, more, false, 1)).toBeUndefined()
    expect(score(1, structuredClone(more), true, 2)).toBeUndefined()
    const live = view('lights', 'rescue', 'flood', 'bridge')
    expect(score(1, live, true, 3)?.accents[0][0]).toBe('bridge')
    expect(score(2, live, true, 30)).toBeUndefined()
    expect(score(3, view(), true, 31)).toBeUndefined()
    expect(score(3, view('bridge'), true, 32)?.accents[0][0]).toBe('bridge')
  })

  it('picks a single accent at 4× and does not drown out an emergency with routine discoveries', () => {
    const score = createScore()
    score(1, view(), true, 1)
    const log = ['learn-tools', 'learn-fire', 'build-village']
    expect(score(1, view(...log), true, 2)?.accents[0][0]).toBe('embers')
    log.push('learn-fire', 'crossing')
    expect(score(1, view(...log), true, 3)).toBeUndefined()
    log.push('exchange', 'flood')
    expect(score(1, view(...log), true, 3.2)?.accents[0][0]).toBe('tide')
    expect(score(1, view(...log), true, 12)).toBeUndefined()
  })

  it('plays both the lights at 10290 and the rescue at 10458 in the 4× crossing', () => {
    const score = createScore()
    score(1, view(), true, 0)
    expect(score(1, view('lights'), true, 1)?.accents[0][0]).toBe('knock')
    expect(score(1, view('lights', 'rescue'), true, 5.2)?.accents[0][0]).toBe('light')
  })

  it('identifies the machine takeover from the decision, not just its timestamp', () => {
    for (const uprising of [true, false]) {
      const score = createScore()
      score(1, view(), true, 0)
      const automation = { checked: true, cities: [], uprising, blackout: [] }
      const cue = score(1, { ...view('automation-check'), automation }, true, 1)
      expect(cue?.accents[0][0]).toBe(uprising ? 'machine' : undefined)
    }
  })

  it('returns the light signal at the ferry and keeps other endings distinct', () => {
    const score = createScore()
    score(1, view(), true, 0)
    const lights = score(1, view('flood', 'lights'), true, 1)!
    expect(lights.accents.map(([name]) => name)).toEqual(Array(4).fill('knock'))
    const ferry = score(1, view('flood', 'lights', 'automation-ferry', 'finished'), true, 15)!
    expect(ferry.accents.slice(0, 4)).toEqual(lights.accents)
    expect(ferry.accents.at(-1)?.[0]).toBe('horn')
    for (const ending of ['peace', 'restored', 'isolated']) {
      const other = createScore()
      other(1, view(), true, 0)
      const cue = other(1, view('automation-' + ending, 'finished'), true, 1)!
      expect(cue.accents.map(([name]) => name)).not.toContain('horn')
    }
  })
})

it('balances left and right traffic by distance, keeping the loudest car as the ceiling', () => {
  const sources = localMix([
    { kind: 'car', gain: .8, pan: 1 }, { kind: 'car', gain: .4, pan: -1 },
    { kind: 'fire', gain: 0, pan: .3 },
  ])
  expect(sources.size).toBe(1)
  const car = sources.get('car')!
  expect(car.gain).toBe(.8)
  expect(car.leftRight / car.weight).toBeCloseTo(.6)
})
