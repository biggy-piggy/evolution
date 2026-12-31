import { expect, it } from 'vitest'
import { advance, initializeGame, newGame } from './engine'
import type { Command, Reply } from './protocol'
import { createRuntime } from './runtime'

it('продвигает одни часы независимо от размера пакета шагов и сохраняет исходное состояние', () => {
  const initial = newGame('сравнение')
  const one = advance(initial, 100)
  expect(one).toEqual(advance(advance(initial, 40), 60))
  expect(one.tick).toBe(100)
  expect(one.map).toBe(initial.map)
  expect(initial.tick).toBe(0)
})

const start = (sessionId: number, paused = true): Command =>
  ({ type: 'start', sessionId, seed: 'часы', stock: null, speed: 1, paused, hidden: false })

function clock(makeGame = newGame) {
  const replies: Reply[] = []
  const runtime = createRuntime(({ seed }) => makeGame(seed), reply => replies.push(reply))
  const tick = () => {
    const reply = replies.at(-1)
    return reply && 'snapshot' in reply ? reply.snapshot.tick : undefined
  }
  return { ...runtime, replies, tick }
}

it('сохраняет дробь шага при смене скорости и не считает скрытое время', () => {
  const { command, update, tick, replies } = clock()
  command(start(1), 0)
  expect(replies[0]).toMatchObject({ type: 'ready', sessionId: 1 })
  update(600)
  expect(tick()).toBe(0)

  command({ type: 'resume', sessionId: 1 }, 600)
  command({ type: 'speed', sessionId: 1, speed: 2 }, 650)
  update(675)
  expect(tick()).toBe(1)
  command({ type: 'speed', sessionId: 1, speed: 4 }, 675)
  command({ type: 'visibility', sessionId: 1, hidden: true }, 700)
  update(2000)
  expect(tick()).toBe(2)

  command({ type: 'pause', sessionId: 1 }, 2000)
  command({ type: 'visibility', sessionId: 1, hidden: false }, 2500)
  update(4000)
  expect(tick()).toBe(2)
  command({ type: 'resume', sessionId: 1 }, 4000)
  update(4050)
  expect(tick()).toBe(4)
  expect(replies.filter(reply => 'map' in reply)).toHaveLength(1)
})

it('игнорирует команды и запоздалый старт старой сессии даже после остановки', () => {
  const { command, update, tick, replies } = clock()
  command(start(1, false), 0)
  command(start(2, false), 100)
  command({ type: 'pause', sessionId: 1 }, 100)
  command(start(1), 150)
  update(200)
  expect(tick()).toBe(1)
  expect(replies.at(-1)?.sessionId).toBe(2)

  command({ type: 'stop', sessionId: 2 }, 210)
  const count = replies.length
  command(start(2), 300)
  update(400)
  expect(replies).toHaveLength(count)
})

it('возвращает только один finished и одно событие на точной границе', () => {
  const { command, update, replies } = clock(seed => ({ ...newGame(seed), tick: 17999 }))
  command(start(1, false), 0)
  update(200)
  command({ type: 'resume', sessionId: 1 }, 400)
  update(500)

  const finishes = replies.filter(reply => reply.type === 'finished')
  expect(finishes).toHaveLength(1)
  expect(finishes[0]).toMatchObject({
    sessionId: 1,
    snapshot: { tick: 18000, events: [{ kind: 'finished', tick: 18000 }] },
  })
})

it('сообщает об ошибке запуска под идентификатором сессии и допускает новый старт', () => {
  const { command, replies } = clock(seed => {
    if (seed === 'ошибка') throw new Error('Сбой генерации')
    return newGame(seed)
  })
  command({ ...start(1), type: 'start', seed: 'ошибка', stock: null, paused: true, speed: 1, hidden: false }, 0)
  command(start(2), 100)
  expect(replies[0]).toEqual({ type: 'error', sessionId: 1, message: 'Сбой генерации' })
  expect(replies[1]).toMatchObject({ type: 'ready', sessionId: 2 })
})

it('завершает 30 минут на дробной начальной отметке после ровно 36000 обновлений', () => {
  let finalTick = 0
  let finished = 0
  let snapshots = 0
  const { command, update } = createRuntime(({ seed }) => newGame(seed), reply => {
    if (reply.type === 'error') throw Error(reply.message)
    if (reply.type === 'ready') return
    finalTick = reply.snapshot.tick
    if (reply.type === 'finished') finished++
    snapshots++
  })
  const origin = 1000.2
  command(start(1), origin)
  command({ type: 'resume', sessionId: 1 }, origin)
  for (let i = 1; i <= 36000; i++) update(origin + i * 50)
  expect(finalTick).toBe(18000)
  expect(snapshots).toBe(18000)
  expect(finished).toBe(1)
})

it('сохраняет собственное состояние генератора для каждого seed', () => {
  const first = newGame('сравнение')
  expect(first.rngState).toEqual(expect.any(Number))
  expect(newGame('сравнение').rngState).toBe(first.rngState)
  expect(newGame('другой исход').rngState).not.toBe(first.rngState)
  expect(advance(first, 100).rngState).toBe(advance(advance(first, 40), 60).rngState)
})

it('на старте v2 с seed=1 все пять общин кормятся до финала, покидая бедные угодья', () => {
  const initial = newGame('1', { legacy: true })
  let state = initial
  const observations = initial.communities.map(c => ({
    tribeId: c.tribeId, home: c.cellId, minimum: c.food, visitedRichGround: false, returnedFed: false,
  }))
  while (state.tick < state.endTick) {
    state = advance(state, 1)
    for (const [index, group] of state.communities.entries()) {
      const observed = observations[index]
      observed.minimum = Math.min(observed.minimum, group.food)
      if (state.map.cells[group.cellId].food > state.map.cells[observed.home].food + 0.2 && group.nextCellId === null) {
        observed.visitedRichGround = true
      }
      if (observed.visitedRichGround && group.cellId === observed.home && group.food > 18) observed.returnedFed = true
    }
  }
  expect(observations.filter(observed => observed.minimum <= 0)).toEqual([])
  const poorCamps = observations.filter(observed => initial.map.cells[observed.home].food < 0.4)
  expect(poorCamps).toHaveLength(4)
  expect(poorCamps.every(observed => observed.visitedRichGround && observed.returnedFed)).toBe(true)
})

it('объясняет нехватку пищи, когда плодородное место отделено водой', () => {
  const { map } = newGame('1')
  const [camp] = map.starts
  const island = map.cells.find(cell => cell.id !== camp.cellId && !map.cells[camp.cellId].neighbors.includes(cell.id))!.id
  const cells = map.cells.map(cell => ({
    ...cell, food: cell.id === island ? 1 : 0,
    height: cell.id === camp.cellId || cell.id === island ? 0.02 : -0.02,
  }))
  const initial = initializeGame({ ...map, cells, starts: [camp] })
  const { communities: [group] } = advance(initial, 3000)
  expect(group).toMatchObject({
    cellId: camp.cellId, food: 0, mood: 'Тревога', reason: 'Рядом нет доступных угодий, где сбор покрыл бы расход на дорогу.',
  })
})

it('сообщает об убыли запаса, если сбор меньше расхода на выход и возвращение', () => {
  const { map } = newGame('1')
  const [camp] = map.starts
  const cells = map.cells.map(cell => ({ ...cell, food: cell.id === camp.cellId ? 0.2 : 0.35 }))
  const initial = initializeGame({ ...map, cells, starts: [camp] })
  const departure = advance(initial, 400).communities[0]
  const returned = advance(initial, 542).communities[0]
  expect(returned.cellId).toBe(camp.cellId)
  expect(returned.food).toBeLessThan(departure.food)
  expect(returned.reason).toBe('Сбор не покрыл расход припасов за дорогу.')
})
