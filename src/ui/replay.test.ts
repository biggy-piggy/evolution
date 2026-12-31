import { afterEach, expect, it, vi } from 'vitest'
import { createGame } from '../sim/crossing'
import { advance, snapshotOf } from '../sim/engine'
import type { Command, RuntimeReply } from '../sim/protocol'
import { createRuntime } from '../sim/runtime'
import { createSession, type SessionWorker } from './session'

afterEach(() => { vi.useRealTimers() })

function setup(stock: null | 80 = 80) {
  vi.useFakeTimers()
  const commands: Command[] = []
  const delayed: RuntimeReply[] = []
  let defer = false
  let terminated = false
  const options = { seed: '9', stock }
  const runtime = createRuntime(createGame, reply => {
    if (defer) delayed.push(structuredClone(reply))
    else deliver(structuredClone(reply))
  })
  const worker: SessionWorker = {
    onmessage: null, onerror: null, onmessageerror: null,
    postMessage(command) {
      commands.push(command)
      runtime.command(command, performance.now())
    },
    terminate() { terminated = true },
  }
  function deliver(reply: RuntimeReply) {
    worker.onmessage?.(new MessageEvent('message', { data: reply }))
  }
  const session = createSession(() => worker, options)
  session.start(options, false)
  const pass = (ms: number) => {
    vi.advanceTimersByTime(ms)
    runtime.update(performance.now())
  }
  return {
    session, runtime, commands, options, pass, terminated: () => terminated,
    fail() { deliver({ type: 'error', sessionId: 1, message: 'Сбой симуляции' }) },
    delay() { defer = true },
    flush() { defer = false; delayed.splice(0).forEach(deliver) },
  }
}

it('на 4× воспроизводит уже виденный перешеек, и лишь затем снова запускает расчёт', () => {
  const { session, commands, pass, runtime, options } = setup()
  session.togglePause()
  pass(16_000)
  const boundary = runtime.current()!.state
  expect(boundary.tick).toBe(7520)
  session.seek(7490)
  expect(session.getState()).toMatchObject({ paused: true, snapshot: { tick: 7490, events: [{ kind: 'drought', tick: 7201 }] }, present: { tick: 7520 } })
  expect(commands.at(-1)?.type).toBe('pause')
  session.setSpeed(4)
  session.togglePause()
  pass(250)
  expect(session.getState().snapshot?.events.at(-1)).toMatchObject({ kind: 'crossing', tick: 7500 })
  expect(runtime.current()!.state).toBe(boundary)
  session.setHidden(true)
  pass(2000)
  expect(session.getState().world?.playback.current.tick).toBe(7500)
  session.setHidden(false)
  pass(475)
  expect(runtime.current()!.state).toBe(boundary)
  expect(commands.filter(c => c.type === 'resume')).toHaveLength(1)
  pass(25)
  expect(session.getState().present).toBeUndefined()
  expect(commands.filter(c => c.type === 'resume')).toHaveLength(2)
  pass(1000)
  session.togglePause()
  expect(session.getState().snapshot).toEqual(snapshotOf(advance(createGame(options), 360)))
  session.dispose()
})

it('не меняет границу сохранения при просмотре, поздний пакет остаётся в настоящем', () => {
  const app = setup(null)
  const { session, commands, pass, runtime } = app
  session.togglePause()
  pass(6000)
  app.delay()
  pass(150)
  session.seek(30)
  app.flush()
  expect(session.getState()).toMatchObject({ snapshot: { tick: 30 }, present: { tick: 61 } })
  expect(runtime.current()?.carryMicros).toBe(50_000)
  session.togglePause()
  pass(550)
  session.togglePause()
  expect(session.getState().snapshot?.tick).toBe(35)
  session.seek(-100)
  expect(session.getState().snapshot?.tick).toBe(0)
  session.seek(20000)
  expect(session.getState()).toMatchObject({ snapshot: { tick: 61 }, paused: true })
  expect(session.getState().present).toBeUndefined()
  expect(commands.filter(c => c.type === 'pause')).toHaveLength(1)
  session.togglePause()
  pass(50)
  expect(session.getState().world?.playback.current.tick).toBe(62)
  session.dispose()
})

it.each([null, 80] as const)('после финала можно перематывать и досмотреть ровно один финал без Worker (%s)', stock => {
  const { session, commands, pass, terminated } = setup(stock)
  session.togglePause()
  pass(1_800_000)
  const end = session.getState().snapshot!
  expect(terminated()).toBe(true)
  const count = commands.length
  session.seek(end.tick - 10)
  expect(session.getState().snapshot?.events.some(e => e.kind === 'finished')).toBe(false)
  session.setSpeed(4)
  session.togglePause()
  pass(250)
  expect(session.getState().snapshot).toBe(end)
  expect(session.getState()).toMatchObject({ status: 'finished', paused: true })
  expect(session.getState().present).toBeUndefined()
  expect(commands).toHaveLength(count)
  expect(vi.getTimerCount()).toBe(0)
})

it('при сбое симуляции останавливает повтор и не позволяет снова включить его', () => {
  const app = setup()
  app.session.togglePause()
  app.pass(2000)
  app.session.seek(7200)
  app.session.togglePause()
  app.fail()
  app.session.togglePause()
  expect(app.session.getState()).toMatchObject({ status: 'error', paused: true })
  expect(vi.getTimerCount()).toBe(0)
})

it('сбрасывает просмотр и его таймер при смене партии', () => {
  const { session, pass } = setup()
  session.togglePause()
  pass(2000)
  session.seek(7200)
  session.togglePause()
  session.start({ seed: 'eyra', stock: 10 }, false)
  pass(5000)
  expect(session.getState()).toMatchObject({ paused: true, snapshot: { tick: 7200 } })
  expect(session.getState().present).toBeUndefined()
  expect(vi.getTimerCount()).toBe(0)
  session.dispose()
})
