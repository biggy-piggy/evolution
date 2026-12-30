import { deepStrictEqual } from 'node:assert'
import { expect, it } from 'vitest'
import { advance, newGame, snapshotOf } from './engine'
import { buildingsAt, describeCommunity, framesAt, historyAt, remember } from './history'
import type { Connection, Snapshot } from './protocol'
import { createRuntime } from './runtime'

// Each replay compares two complete 18,000-tick archives, including intermediate shore frames.
it('сохраняет шесть эпох и оба берега в истории после финала', { timeout: 20000 }, () => {
  const start = newGame('eyra')
  const middle = advance(start, 7500)
  const frozen = structuredClone(snapshotOf(middle))
  const end = advance(middle, 10500)
  expect(end.tick).toBe(18000)
  expect(advance(end, 10)).toBe(end)
  // Use native equality for the complete multi-megabyte archives.
  deepStrictEqual(snapshotOf(middle), frozen)
  deepStrictEqual(snapshotOf(advance(start, 18000)), snapshotOf(end))
  for (const { cellId } of start.map.starts) {
    const rows = historyAt(end, cellId)
    const ticks = rows.map(row => row.tick)
    expect(ticks).toEqual([...new Set(ticks)].sort((a, b) => a - b))
    expect(ticks).toEqual(expect.arrayContaining([0, 3000, 6000, 7500, 9000, 12000, 15000, 18000]))
    expect(rows.find(row => row.tick === 7500)?.seaLevel).toBe(middle.seaLevel)
    expect(rows.at(-1)?.seaLevel).toBe(end.seaLevel)
  }
  expect(historyAt(end, -1)).toEqual([])
})

it('передаёт изменения истории за весь пакет и только новые события', { timeout: 20000 }, () => {
  const game = newGame('4')
  const packets: Snapshot[] = []
  const runtime = createRuntime(() => game, reply => {
    if (reply.type === 'error') throw Error(reply.message)
    packets.push(structuredClone(reply.snapshot))
  })
  runtime.command({ type: 'start', seed: '4', stock: null, speed: 1, paused: false, hidden: false, sessionId: 1 }, 0)
  for (const tick of [7500, 7501, 12000, 18000]) runtime.update(tick * 100)
  const end = advance(game, 18000)
  expect(packets).toHaveLength(5)
  expect(packets[2].history ?? []).toHaveLength(0)
  expect(packets.flatMap(p => p.history ?? [])).toEqual(end.history)
  expect(packets.flatMap(p => p.events)).toEqual(end.events)
  deepStrictEqual(packets.flatMap(p => p.coastline ?? []), end.coastline)
})

it('запоминает потерю сухого пути, возвращает постройки и событие именно у переправы', () => {
  const initial = newGame('eyra')
  const cell = initial.map.cells.find(c => c.height < 0 && c.height > -0.02)!
  const path = [cell.neighbors[0], cell.id, cell.neighbors[1]]
  const trail: Connection = { path, from: 'aru', to: 'neya', mode: 'trail', span: [], trips: 0 }
  const low = Math.min(...path.map(id => initial.map.cells[id].height)) - 0.001
  const dry = remember({
    ...initial, tick: 23, seaLevel: low, map: { ...initial.map, seaLevel: low }, links: [trail],
  }, initial)
  const wet = remember({ ...dry, tick: 27, seaLevel: 0, map: initial.map }, dry)
  const event = {
    id: 'bridge:aru:neya', kind: 'bridge', participants: ['aru', 'neya'] as const,
    title: 'Появился мост', reason: 'Порты торгуют.', cellId: path[0], causeIds: [], tick: 63,
  }
  const built = remember({
    ...wet, tick: 63, events: [event], links: [{ ...trail, mode: 'bridge', trips: 3, span: path }],
  }, wet)
  const history = historyAt(built, cell.id)
  expect(history.map(row => [row.tick, row.dry])).toEqual([[0, false], [23, true], [27, false], [63, false]])
  expect(history.at(-1)).toMatchObject({ eventId: event.id, connection: 'bridge', path })
  expect(historyAt(built, initial.map.starts[0].cellId).at(-1)?.eventId).toBeUndefined()
})

it('помнит оба момента смены берега в незаселённой ячейке без событий', () => {
  const game = newGame('eyra')
  const cell = game.map.cells.find(c => c.height < -0.009 && c.height > -0.011)!
  let state = game
  const changes = []
  const transitions = []
  for (let tick = 1; tick <= 12000; tick++) {
    const dry = cell.height > state.seaLevel
    state = advance(state, 1)
    if (dry !== (cell.height > state.seaLevel)) {
      changes.push([tick, !dry, state.seaLevel])
      transitions.push({ tick, weather: state.weather, communities: state.communities.map(describeCommunity),
        links: state.links })
    }
  }
  const rows = historyAt(state, cell.id)
  const replay = { ...structuredClone(snapshotOf(state)), map: game.map }
  expect(historyAt(replay, cell.id)).toEqual(rows)
  for (const exact of transitions) {
    const show = framesAt(replay, cell.height).find(row => row.tick === exact.tick)
    expect(show).toMatchObject(exact)
  }
  expect(changes).toHaveLength(2)
  expect(rows.filter((row, i) => i && row.dry !== rows[i - 1].dry)
    .map(row => [row.tick, row.dry, row.seaLevel])).toEqual(changes)
  expect(state.history!.length).toBeLessThan(500)
})

it('различает постройки удалённого порта и города и не переносит финал на чужой маршрут', () => {
  const initial = newGame('eyra')
  const [group, second, third, fourth] = initial.communities
  const home = group.society!.home
  const port = initial.map.cells[home].neighbors[0]
  const other = [third.cellId, fourth.cellId]
  const local = { ...group, society: { ...group.society!, port, buildings: ['city', 'port'] as const } }
  const end = remember({
    ...initial, tick: 18000, communities: [local, ...initial.communities.slice(1)],
    links: [{ from: third.tribeId, to: fourth.tribeId, mode: 'road', path: other, span: [], trips: 5 }],
    events: [{ id: 'finished', kind: 'finished', tick: 18000, title: 'Финал', reason: '', causeIds: [],
      cellId: second.cellId, participants: initial.communities.map(g => g.tribeId) }],
  }, initial)
  expect(historyAt(end, home).at(-1)?.buildings).toEqual(['city'])
  expect(historyAt(end, port).at(-1)?.buildings).toEqual(['port'])
  expect(historyAt(end, second.cellId).at(-1)?.eventId).toBe('finished')
  expect(historyAt(end, third.cellId).at(-1)?.eventId).toBeUndefined()
})

it('показывает плотину и канал по адресу водозабора, даже когда русло пересохло', () => {
  const group = newGame('eyra').communities[0]
  const home = group.society!.home
  const site = { ...group, society: { ...group.society!, waterworks: { source: home + 1, outlet: home + 2 },
    buildings: ['city', 'canal', 'dam'] as const } }
  expect(buildingsAt(site, home)).toEqual(['city'])
  expect(buildingsAt(site, home + 1)).toEqual(['canal', 'dam'])
})

it('не добавляет береговой кадр при возврате к тому же сезону без затопления', () => {
  const before = advance(newGame('eyra'), 6298)
  const original = advance(before, 1)
  expect(before.map.cells.some(cell => (cell.height > before.seaLevel)
    !== (cell.height > original.seaLevel))).toBe(false)
  advance(before, 400)
  const replay = advance(before, 1)
  expect(original.coastline).toBe(before.coastline)
  expect(replay.coastline).toBe(before.coastline)
})

it('сначала находит событие в самом городе, даже если на том же шаге груз прибыл в порт', () => {
  const game = newGame('eyra')
  const [a, b] = game.communities
  const port = game.map.cells[b.cellId].neighbors[0]
  const link: Connection = { path: [a.cellId, port, b.cellId], span: [a.cellId, port],
    from: a.tribeId, to: b.tribeId, mode: 'ferry', trips: 1 }
  const delivery = { tick: 23, id: 'delivery', kind: 'trade', cellId: port, participants: [link.from, link.to],
    title: 'Груз на другом берегу', reason: '', causeIds: [] }
  const exchange = { ...delivery, id: 'exchange', kind: 'shared-boats', cellId: b.cellId, title: 'Обмен опытом' }
  const state = remember({ ...game, tick: 23, links: [link], events: [delivery, exchange] }, game)
  expect(historyAt(state, b.cellId).at(-1)?.eventId).toBe(exchange.id)
  expect(historyAt(state, port).at(-1)?.eventId).toBe(delivery.id)
})
