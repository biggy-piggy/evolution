import { describe, expect, it } from 'vitest'
import type { Command, Reply, Snapshot } from '../sim/protocol'
import type { WorldMap } from '../world/types'
import { createSession, formatTime, readSession, sessionUrl, type SessionWorker } from './session'

const eyra = { seed: 'eyra', stock: 80 } as const
const map: WorldMap = {
  seed: 'eyra', seaLevel: 0, generatorVersion: 1, cells: [], starts: [], faces: [], usedFallback: false,
}
const snapshot = (tick: number): Snapshot => ({ tick, seaLevel: 0, communities: [], events: [] })

function setup() {
  const workers: FakeWorker[] = []
  const session = createSession(() => {
    const worker = new FakeWorker()
    workers.push(worker)
    return worker
  })
  return { session, workers }
}

class FakeWorker implements SessionWorker {
  onmessage: SessionWorker['onmessage'] = null
  onerror: SessionWorker['onerror'] = null
  onmessageerror: SessionWorker['onmessageerror'] = null
  commands: Command[] = []
  terminated = false

  postMessage(command: Command) { this.commands.push(command) }
  terminate() { this.terminated = true }
  reply(reply: Reply) { this.onmessage?.(new MessageEvent('message', { data: reply })) }
}

describe('сессия', () => {
  it('подтверждает только последнюю паузу, даже если на том же шаге сохранялись дважды', () => {
    const { session, workers } = setup()
    session.start({ seed: 'eyra', stock: null }, false)
    const [worker] = workers
    const saved = { kind: 'saved', tick: 300 } as const
    worker.reply({ type: 'ready', sessionId: 1, map, snapshot: snapshot(300) })
    worker.reply({ type: 'save', sessionId: 1, save: saved })
    session.togglePause()
    session.togglePause()
    expect(session.getState().save).toBeUndefined()
    session.togglePause()
    session.togglePause()
    worker.reply({ type: 'save', sessionId: 1, save: { ...saved, pauseId: 1 } })
    expect(session.getState().save).toBeUndefined()
    const warning = { kind: 'warning', message: 'В другой вкладке есть более новое сохранение.' } as const
    worker.reply({ type: 'save', sessionId: 1, save: warning })
    worker.reply({ type: 'save', sessionId: 1, save: { ...saved, pauseId: 1 } })
    expect(session.getState().save).toEqual(warning)
    worker.reply({ type: 'save', sessionId: 1, save: { ...saved, pauseId: 2 } })
    expect(session.getState().save).toMatchObject(saved)
    expect(worker.commands.at(-1)).toMatchObject({ type: 'pause', pauseId: 2 })
  })

  it('показывает сохранённый финал без повторного запуска часов и очищает статус при новом старте', () => {
    const { session, workers } = setup()
    const options = { seed: 'eyra', stock: null }
    session.start(options, false)
    const saved = { kind: 'restored', tick: 18000 } as const
    workers[0].reply({ type: 'save', sessionId: 1, save: saved })
    workers[0].reply({ type: 'ready', sessionId: 1, map, snapshot: snapshot(18000) })
    expect(session.getState()).toMatchObject({ status: 'finished', paused: true, save: saved })
    expect(workers[0].terminated).toBe(true)
    session.togglePause()
    expect(workers[0].commands).toHaveLength(1)
    session.start(options, false, true)
    expect(workers[1].commands[0]).toMatchObject({ sessionId: 2, fresh: true })
    workers[1].reply({ type: 'save', sessionId: 1, save: saved })
    expect(session.getState().save).toBeUndefined()
    workers[1].reply({ type: 'ready', sessionId: 2, map, snapshot: snapshot(0) })
    workers[1].reply({ type: 'save', sessionId: 2, save: { kind: 'warning', message: 'Нет места' } })
    session.togglePause()
    expect(session.getState()).toMatchObject({ status: 'ready', paused: false, save: { kind: 'warning' } })
  })

  it('запускает обычную игру и демонстрацию на паузе с их скоростями', () => {
    const { session, workers } = setup()
    session.start({ seed: 'other', stock: null }, false)
    expect(workers[0].commands).toEqual([
      { type: 'start', sessionId: 1, seed: 'other', stock: null, speed: 1, paused: true, hidden: false },
    ])
    session.start(eyra, true)
    expect(workers[1].commands).toEqual([
      { type: 'start', sessionId: 2, seed: 'eyra', stock: 80, speed: 2, paused: true, hidden: true },
    ])
  })

  it('во время движения обновляет ref на каждом снимке, а HUD при смене секунды или событий', () => {
    const { session, workers } = setup()
    session.start(eyra, false)
    workers[0].reply({ type: 'ready', sessionId: 1, map, snapshot: snapshot(7200) })
    session.togglePause()
    const initial = session.getState()
    workers[0].reply({ type: 'snapshot', sessionId: 1, snapshot: snapshot(7201) })
    expect(initial.world?.playback.current.tick).toBe(7201)
    expect(session.getState()).toBe(initial)
    const event = { id: 'shore', title: 'Отступило море', kind: 'shore', tick: 7202, cellId: 0, reason: 'Лёд', participants: [], causeIds: [] }
    workers[0].reply({ type: 'snapshot', sessionId: 1, snapshot: { ...snapshot(7202), events: [event] } })
    expect(session.getState().snapshot?.events).toEqual([event])
    workers[0].reply({ type: 'snapshot', sessionId: 1, snapshot: { ...snapshot(7210), events: [event] } })
    expect(session.getState().snapshot?.tick).toBe(7210)
    expect(session.getState().world).toBe(initial.world)
  })

  it.each(['ручная пауза', 'скрытие вкладки'])('%s публикует промежуточную позицию и поздний ответ', (suspension) => {
    const { session, workers } = setup()
    session.start(eyra, false)
    const worker = workers[0]
    worker.reply({ type: 'ready', sessionId: 1, map, snapshot: snapshot(10370) })
    session.togglePause()

    const intermediate = snapshot(10376)
    worker.reply({ type: 'snapshot', sessionId: 1, snapshot: intermediate })
    expect(session.getState().snapshot?.tick).toBe(10370)
    if (suspension === 'ручная пауза') session.togglePause()
    else session.setHidden(true)
    expect.soft(session.getState().snapshot).toBe(intermediate)

    const late = snapshot(10378)
    worker.reply({ type: 'snapshot', sessionId: 1, snapshot: late })
    expect.soft(session.getState().snapshot).toBe(late)
    worker.reply({ type: 'snapshot', sessionId: 1, snapshot: snapshot(10377) })
    expect(session.getState().snapshot).toBe(late)
  })

  it('при перезапуске держит прежнюю карту до ready и отбрасывает запоздавшие ответы и ошибки', () => {
    const { session, workers } = setup()
    session.start(eyra, false)
    const old = workers[0]
    old.reply({ type: 'ready', sessionId: 1, map, snapshot: snapshot(7200) })
    const priorWorld = session.getState().world
    const lateMessage = old.onmessage
    const lateError = old.onerror
    session.start({ ...eyra, stock: 10 }, false)
    expect(old.commands.at(-1)).toEqual({ type: 'stop', sessionId: 1 })
    expect(old.terminated).toBe(true)
    lateMessage?.(new MessageEvent('message', { data: { type: 'finished', sessionId: 1, snapshot: snapshot(10800) } }))
    lateError?.({ message: 'Запоздалая ошибка' } as ErrorEvent)
    workers[1].reply({ type: 'error', sessionId: 1, message: 'Чужой ответ' })
    expect(session.getState()).toMatchObject({ status: 'loading', world: priorWorld })
    workers[1].reply({ type: 'ready', sessionId: 2, map: { ...map }, snapshot: snapshot(7200) })
    expect(session.getState().world?.playback).not.toBe(priorWorld?.playback)
    expect(session.getState().world?.map).not.toBe(priorWorld?.map)
  })

  it('сохраняет ручную паузу независимо от видимости и фиксирует финиш', () => {
    const { session, workers } = setup()
    session.start(eyra, false)
    const worker = workers[0]
    worker.reply({ type: 'ready', sessionId: 1, map, snapshot: snapshot(7200) })
    session.togglePause()
    session.setSpeed(4)
    session.setHidden(true)
    session.togglePause()
    session.setHidden(false)
    expect(session.getState()).toMatchObject({ paused: true, speed: 4 })
    expect(worker.commands.slice(1)).toEqual([
      { type: 'resume', sessionId: 1 }, { type: 'speed', sessionId: 1, speed: 4 },
      { type: 'visibility', sessionId: 1, hidden: true }, { type: 'pause', sessionId: 1 },
      { type: 'visibility', sessionId: 1, hidden: false },
    ])
    worker.reply({ type: 'finished', sessionId: 1, snapshot: snapshot(10800) })
    session.togglePause()
    expect(session.getState()).toMatchObject({ status: 'finished', paused: true, snapshot: { tick: 10800 } })
    expect(worker.terminated).toBe(true)
  })

  it('показывает ошибку активной партии и освобождает Worker', () => {
    const { session, workers } = setup()
    session.start(eyra, false)
    workers[0].reply({ type: 'error', sessionId: 1, message: 'Повреждённая карта' })
    expect(session.getState()).toMatchObject({ status: 'error', error: 'Повреждённая карта', paused: true })
    expect(workers[0].terminated).toBe(true)
  })
})

describe('ссылки и календарь', () => {
  it('сохраняет начальные условия демонстрации и очищает их для обычного мира', () => {
    const url = 'https://example.test/evolution/?seed=old&scene=eyra&stock=10&keep=yes#view'
    expect(readSession(url)).toEqual({ seed: 'eyra', stock: 10 })
    expect(sessionUrl(url, eyra)).toBe('https://example.test/evolution/?scene=eyra&stock=80&keep=yes#view')
    expect(sessionUrl(url, { seed: 'new', stock: null })).toBe('https://example.test/evolution/?seed=new&keep=yes#view')
    expect(readSession('https://example.test/?scene=eyra&stock=99')).toEqual({ seed: 'eyra', stock: 80 })
    expect(readSession('https://example.test/?seed=0&stock=10')).toEqual({ seed: '0', stock: null })
  })

  it('показывает полные секунды в формате mm:ss', () => {
    expect([0, 9, 10, 7209, 7210, 10800, 18000].map(formatTime))
      .toEqual(['00:00', '00:00', '00:01', '12:00', '12:01', '18:00', '30:00'])
  })
})

it('собирает лишь новые записи одной партии и сохраняет их после остановки Worker', () => {
  const { session, workers } = setup()
  const options = { seed: 'eyra', stock: null }
  session.start(options, false)
  const frame = (tick: number) => ({
    ...snapshot(tick), events: [], links: [],
    weather: { rain: 0, temperature: 16, snow: 0, ice: 0, regions: [], rivers: [] },
  })
  const addition = (tick: number) => ({
    ...snapshot(tick), history: [frame(tick)],
    coastline: [{ ...frame(tick - 5), seaLevel: -0.01 }],
    events: [{ tick, id: String(tick), kind: 'arrival', cellId: 5, participants: [], causeIds: [], title: '', reason: '' }],
  })
  const worker = workers[0]
  worker.reply({ type: 'ready', sessionId: 1, map, snapshot: { ...snapshot(0), history: [frame(0)] } })
  for (const tick of [7500, 7500, 123, 18000]) {
    worker.reply({ type: tick === 18000 ? 'finished' : 'snapshot', sessionId: 1, snapshot: addition(tick), append: true })
  }
  expect(worker.terminated).toBe(true)
  expect(session.getState().snapshot?.history?.map(row => row.tick)).toEqual([0, 7500, 18000])
  expect(session.getState().snapshot?.events.map(event => event.tick)).toEqual([7500, 18000])
  expect(session.getState().snapshot?.coastline?.map(row => row.tick)).toEqual([7495, 17995])
  session.start(options, false)
  workers[1].reply({ type: 'ready', sessionId: 2, map, snapshot: { ...snapshot(0), history: [frame(0)] } })
  expect(session.getState().snapshot?.history?.map(row => row.tick)).toEqual([0])
  expect(session.getState().snapshot?.coastline).toBeUndefined()
  expect(session.getState().snapshot?.events).toEqual([])
})

it('восстанавливает русла из предыдущего кадра, включая поворот русла и полное пересыхание', () => {
  const { session, workers } = setup()
  const climate = { temperature: 0, rain: 0, snow: 0, regions: [], ice: 0, rivers: [5], outlets: [2] }
  session.start({ seed: 'eyra', stock: null }, false)
  const worker = workers[0]
  worker.reply({ type: 'ready', sessionId: 1, map, snapshot: { ...snapshot(0), weather: climate } })
  session.togglePause()
  worker.reply({ type: 'snapshot', sessionId: 1, append: true, snapshot: {
    ...snapshot(1), weather: { ...climate, outlets: [3] },
  } })
  const empty = { ...climate, rivers: [], outlets: undefined }
  worker.reply({ type: 'snapshot', sessionId: 1, append: true, reuseRivers: true,
    snapshot: { ...snapshot(2), weather: { ...empty, rain: 0.4 } } })
  const live = session.getState().world!.playback
  expect(live.current.weather).toMatchObject({ rivers: [5], outlets: [3], rain: 0.4 })
  worker.reply({ type: 'snapshot', sessionId: 1, append: true, snapshot: { ...snapshot(3), weather: empty } })
  expect(live.current.weather?.rivers).toEqual([])
})

it('восстанавливает точное состояние берега из двух шагов в одном пакете без копий речной сети', () => {
  const { session, workers } = setup()
  session.start({ seed: 'eyra', stock: null }, false)
  const worker = workers[0]
  const weather = { temperature: 7, rain: 0.6, snow: 0, regions: [], ice: 0.4, rivers: [5], outlets: [2] }
  worker.reply({ type: 'ready', sessionId: 1, map, snapshot: { ...snapshot(5000), weather } })
  const sparse = { ...weather, ice: 0.41, rivers: [], outlets: undefined }
  const crisis = { kind: 'fire', phase: 'impact', eventId: 'fire', tribeId: 'aru', cellId: 5,
    cells: [5], startedAt: 5001, until: 5002 } as const
  worker.reply({ type: 'finished', sessionId: 1, append: true, reuseRivers: true, recordCoast: true,
    snapshot: { ...snapshot(5002), seaLevel: -0.015, weather: { ...sparse, ice: 0.42 },
      crises: [{ ...crisis, phase: 'recovery' }],
      coastline: [{ ...snapshot(5001), seaLevel: -0.014, events: [], links: [], weather: sparse, crises: [crisis] }] } })
  const archived = session.getState().snapshot?.coastline ?? []
  expect(archived.map(frame => frame.crises?.[0].phase)).toEqual(['impact', 'recovery'])
  expect(archived.map(frame => [frame.tick, frame.seaLevel, frame.weather.ice]))
    .toEqual([[5001, -0.014, 0.41], [5002, -0.015, 0.42]])
  for (const { weather: saved } of archived) {
    expect(saved.rivers).toBe(weather.rivers)
    expect(saved.outlets).toBe(weather.outlets)
  }
})

it('дожидается подтверждения текущей паузы перед переходом в другой мир', async () => {
  const { session, workers } = setup()
  session.start({ seed: 'eyra', stock: null }, false)
  const [worker] = workers
  worker.reply({ type: 'ready', sessionId: 1, map, snapshot: snapshot(70) })
  session.togglePause()
  let done = false
  const saved = session.saveBeforeSwitch().then(() => { done = true })
  expect(worker.commands.at(-1)).toMatchObject({ type: 'pause', pauseId: 1 })
  worker.reply({ type: 'save', sessionId: 1, save: { kind: 'saved', tick: 70 } })
  await Promise.resolve()
  expect(done).toBe(false)
  worker.reply({ type: 'save', sessionId: 1, save: { kind: 'saved', tick: 70, pauseId: 1 } })
  await saved
  expect(session.getState().paused).toBe(true)
})
