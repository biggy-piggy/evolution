import { expect, it } from 'vitest'
import { chapters } from './chapters'
import { advance, newGame, snapshotOf } from './engine'
import type { PlaceFrame, Snapshot, StoryEvent } from './protocol'
import { finalTick } from './time'

function event(id: string, tick: number, kind = id, causeIds: readonly string[] = []): StoryEvent {
  return { id, kind, tick, causeIds, cellId: tick, participants: ['aru', 'neya'], title: id, reason: id }
}

function frame(tick: number, ...events: string[]): PlaceFrame {
  return {
    tick, events, seaLevel: 0, communities: [], links: [],
    weather: { temperature: 0, rain: 0, snow: 0, ice: 0, regions: [], rivers: [] },
  }
}

it('возвращает только события с адресом, участниками и точным кадром', () => {
  const first = event('trade', 100)
  const last = event('rescue', 500)
  const snapshot: Snapshot = {
    tick: finalTick, seaLevel: 0, communities: [],
    events: [last, event('bridge', 300), first, first, event('automation-check', 600),
      { ...event('crossing', 700), participants: [] }, { ...event('loss', 800), cellId: -1 },
      event('finished', finalTick)],
    history: [frame(100, first.id), frame(300), frame(601, 'automation-check'),
      frame(700, 'crossing'), frame(800, 'loss'), frame(finalTick, 'finished')],
    coastline: [frame(500, last.id)],
  }
  const before = structuredClone(snapshot)
  const selected = chapters(snapshot)

  expect(selected).toEqual([first, last])
  expect(selected[0]).toBe(first)
  expect(selected[1]).toBe(last)
  expect(snapshot).toEqual(before)
  expect(chapters({ ...snapshot, history: undefined, coastline: undefined })).toEqual([])
  expect(chapters({ ...snapshot, events: [] })).toEqual([])
})

it('связывает события через промежуточную запись, даже если у неё нет кадра', () => {
  const foundation = event('foundation', 1000, 'rescue')
  const otherRescue = event('other-rescue', 2000, 'rescue')
  const crossing = event('crossing', 4000, 'bridge')
  const response = event('automation-response', 17700, 'automation-response', [foundation.id, crossing.id])
  const ferry = event('automation-ferry', finalTick, 'automation-ferry', [response.id])
  const finished = event('finished', finalTick, 'finished', [crossing.id, ferry.id])
  const snapshot: Snapshot = {
    tick: finalTick, seaLevel: 0, communities: [],
    events: [foundation, otherRescue, crossing, response, ferry, finished],
    history: [frame(foundation.tick, foundation.id), frame(otherRescue.tick, otherRescue.id),
      frame(crossing.tick, crossing.id), frame(finalTick, ferry.id, finished.id)],
  }

  expect(chapters(snapshot)).toEqual([foundation, crossing, ferry])
})

it('выбирает разные последствия и эпохи при отсутствии ссылки из финала', () => {
  const trade = event('land-trade', 1000)
  const resettled = event('resettled', 5000)
  const peace = event('peace', 11000)
  const morePeace = [event('late-peace', 11100, 'peace'), event('another-peace', 11200, 'peace')]
  const routine = [event('automation-warning', 17000), event('automation-forecast', 17100)]
  const events = [trade, resettled, peace, ...morePeace, ...routine]
  const snapshot: Snapshot = {
    tick: finalTick, seaLevel: 0, communities: [], events,
    history: events.map(row => frame(row.tick, row.id)),
  }

  const selected = chapters(snapshot)
  expect(selected).toHaveLength(3)
  expect(selected.map(row => row.kind)).toEqual(['land-trade', 'resettled', 'peace'])
})

it.each([
  ['1', 'automation-peace', false],
  ['eyra', 'automation-peace', true],
  ['9', 'automation-ferry', true],
  ['20', 'automation-restored', true],
  ['70', 'automation-isolated', false],
  ['0', 'automation-peace', true],
  ['4', 'automation-peace', false],
  ['atlas', 'automation-peace', true],
] as const)('собирает три главы мира %s (%s, мост: %s)', { timeout: 20000 }, (seed, outcome, hasBridge) => {
  const snapshot = snapshotOf(advance(newGame(seed), finalTick))
  const selected = chapters(snapshot)
  const finished = snapshot.events.find(row => row.kind === 'finished')

  expect(selected).toHaveLength(3)
  expect(new Set(selected.map(row => row.id)).size).toBe(3)
  expect(selected.map(row => row.tick)).toEqual(selected.map(row => row.tick).sort((a, b) => a - b))
  expect(selected.at(-1)).toMatchObject({ kind: outcome, tick: finalTick })
  expect(selected.some(row => row.kind === 'bridge')).toBe(hasBridge)
  for (const row of selected) {
    expect(row.kind).not.toBe('finished')
    expect(row).toBe(snapshot.events.find(source => source.id === row.id))
    expect(row.cellId).toBeGreaterThanOrEqual(0)
    expect(row.participants.length).toBeGreaterThan(0)
    expect(snapshot.history?.find(shot => shot.tick === row.tick)?.events).toContain(row.id)
  }
  if (hasBridge) {
    expect(finished?.causeIds).toContain(selected.find(row => row.kind === 'bridge')?.id)
  }
  if (seed === 'eyra') {
    const customs = snapshot.communities.flatMap(group => group.memory?.beliefs ?? [])
    const rescue = selected.find(row => row.kind === 'rescue')
    expect(customs.some(custom => custom.sourceEventId === rescue?.id)).toBe(true)
  }
  if (outcome === 'automation-ferry') {
    const response = snapshot.events.find(row => row.kind === 'automation-response')
    const rescue = selected.find(row => row.kind === 'rescue')
    expect(rescue).toBeDefined()
    expect(response?.causeIds).toContain(rescue?.id)
  }
})
