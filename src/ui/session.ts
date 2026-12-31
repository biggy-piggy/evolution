import type { RefObject } from 'react'
import type { Command, Reply, SaveStatus, Snapshot, Speed } from '../sim/protocol'
import { Replay } from '../sim/recording'
import { finalTick, tickMicros } from '../sim/time'
import type { WorldMap } from '../world/types'

export type SessionOptions = { seed: string; stock: 80 | 10 | null }

export function randomWorld(): SessionOptions {
  const values = crypto.getRandomValues(new Uint32Array(2))
  const seed = Array.from(values, value => value.toString(36).padStart(7, '0')).join('')
  return { seed, stock: null }
}

export function readSession(href: string): SessionOptions {
  const params = new URL(href).searchParams
  if (params.get('scene') === 'eyra') {
    return { seed: 'eyra', stock: params.get('stock') === '10' ? 10 : 80 }
  }
  const seed = params.get('seed')
  return seed ? { seed, stock: null } : randomWorld()
}

export function sessionUrl(href: string, { seed, stock }: SessionOptions) {
  const url = new URL(href)
  if (stock === null) {
    url.searchParams.delete('scene')
    url.searchParams.delete('stock')
    url.searchParams.set('seed', seed)
  } else {
    url.searchParams.delete('seed')
    url.searchParams.set('scene', 'eyra')
    url.searchParams.set('stock', String(stock))
  }
  return url.href
}

function wholeSeconds(tick: number) {
  return Math.floor(tick * tickMicros / 1_000_000)
}

export function formatTime(tick: number) {
  const seconds = wholeSeconds(tick)
  return [Math.floor(seconds / 60), seconds % 60].map(value => String(value).padStart(2, '0')).join(':')
}

export interface SessionWorker {
  onmessage: ((event: MessageEvent<Reply>) => void) | null
  onerror: ((event: ErrorEvent) => void) | null
  onmessageerror: ((event: MessageEvent) => void) | null
  postMessage(command: Command): void
  terminate(): void
}

interface ReadyWorld {
  id: number
  map: WorldMap
  playback: RefObject<Snapshot>
}

export interface SessionState {
  options: SessionOptions
  status: 'loading' | 'ready' | 'finished' | 'error'
  speed: Speed
  paused: boolean
  error?: string
  save?: SaveStatus
  world?: ReadyWorld
  snapshot?: Snapshot
  /** Live simulation stays paused here while snapshot and playback follow the recording. */
  present?: Snapshot
  recordingFrom?: number
  seekId?: number
}

export function createSession(
  createWorker: () => SessionWorker,
  initial: SessionOptions = randomWorld(),
) {
  const listeners = new Set<() => void>()
  let sessionId = 0
  let pauseId = 0
  let pendingPause: number | undefined
  let worker: SessionWorker | undefined
  let hidden = false
  let replay = new Replay()
  let timer: ReturnType<typeof setInterval> | undefined
  let cursorMicros = 0
  let lastTime = 0
  let state: SessionState = initialState(initial)

  function initialState(options: SessionOptions): SessionState {
    return { options, status: 'loading', speed: options.stock === null ? 1 : 2, paused: true }
  }

  function publish(next: SessionState) {
    state = next
    listeners.forEach(listener => listener())
  }

  function release(stop: boolean) {
    const current = worker
    worker = undefined
    if (!current) return
    current.onmessage = current.onerror = current.onmessageerror = null
    try {
      if (stop) current.postMessage({ type: 'stop', sessionId } satisfies Command)
    } catch {
      // The worker can already be unavailable when the page is closing.
    } finally {
      current.terminate()
    }
  }

  function fail(message: string) {
    stopClock()
    release(false)
    publish({ ...state, status: 'error', paused: true, present: undefined, error: message })
  }

  function post(command: Command) {
    try {
      worker?.postMessage(command)
    } catch {
      fail('Не удалось передать команду симуляции.')
    }
  }

  function stopClock() {
    clearInterval(timer)
    timer = undefined
  }

  function startClock() {
    if (hidden || state.paused || !state.present || timer !== undefined) return
    lastTime = Math.round(performance.now() * 1000)
    timer = setInterval(updateReplay, 25)
  }

  function updateReplay() {
    const { present, world, snapshot } = state
    if (!world || !present || !snapshot || hidden || state.paused) return
    const now = Math.round(performance.now() * 1000)
    cursorMicros += Math.max(0, now - lastTime) * state.speed
    lastTime = now
    const tick = Math.floor(cursorMicros / tickMicros)
    if (tick >= present.tick) {
      stopClock()
      world.playback.current = present
      const finished = state.status === 'finished'
      publish({ ...state, present: undefined, snapshot: present, paused: finished })
      if (!finished) post({ type: 'resume', sessionId })
    } else if (tick !== world.playback.current.tick) {
      const view = replay.at(tick, present)
      world.playback.current = view
      if (wholeSeconds(tick) !== wholeSeconds(snapshot.tick) || view.events.length !== snapshot.events.length) {
        publish({ ...state, snapshot: view })
      }
    }
  }

  function pauseLive() {
    pendingPause = state.options.stock === null ? ++pauseId : undefined
    const save = pendingPause && state.save?.kind !== 'warning' ? undefined : state.save
    publish({ ...state, paused: true, save, snapshot: state.world?.playback.current ?? state.snapshot })
    post({ type: 'pause', sessionId, ...(pendingPause && { pauseId: pendingPause }) })
  }

  // Switching worlds terminates the current Worker. Give its pause transaction
  // a chance to finish, including when a manual pause is already in flight.
  async function saveBeforeSwitch() {
    if (state.status !== 'ready' || state.options.stock !== null || state.save?.kind === 'warning') return
    if (!state.paused && !state.present) pauseLive()
    if (pendingPause === undefined) return
    const id = sessionId
    await new Promise<void>(resolve => {
      function finish() {
        clearTimeout(timeout)
        listeners.delete(check)
        resolve()
      }
      function check() {
        if (id !== sessionId || state.status !== 'ready' || pendingPause === undefined || state.save?.kind === 'warning') finish()
      }
      const timeout = setTimeout(finish, 6000)
      listeners.add(check)
      check()
    })
  }

  function seek(request: number) {
    if (!Number.isFinite(request) || (state.status !== 'ready' && state.status !== 'finished') || !state.world) return
    if (!state.present && !state.paused) pauseLive()
    if (!state.world || state.error) return
    stopClock()
    const { world } = state
    const live = state.present ?? world.playback.current
    const first = live.history?.[0]?.tick ?? replay.firstTick ?? live.tick
    const tick = Math.max(first, Math.min(live.tick, Math.round(request)))
    cursorMicros = tick * tickMicros
    const snapshot = replay.at(tick, live)
    world.playback.current = snapshot
    publish({ ...state, paused: true, snapshot, present: tick < live.tick ? live : undefined,
      seekId: (state.seekId ?? 0) + 1 })
  }

  function receive(reply: Reply) {
    if (reply.sessionId !== sessionId) return
    if (reply.type === 'save') {
      // The same whole tick may have been saved earlier with a smaller remainder.
      if (reply.save.kind !== 'warning') {
        if (reply.save.tick !== finalTick && pendingPause !== undefined && reply.save.pauseId !== pendingPause) return
        pendingPause = undefined
      }
      publish({ ...state, save: reply.save })
      return
    }
    if (reply.type === 'error') {
      fail(reply.message)
      return
    }
    let { snapshot } = reply
    if (reply.type === 'ready') {
      if (state.status !== 'loading') return
      replay.append(reply.recording ?? [])
      const finished = snapshot.tick === finalTick
      if (finished) release(false)
      publish({ ...state, recordingFrom: replay.firstTick, status: finished ? 'finished' : 'ready', world: { id: sessionId, map: reply.map, playback: { current: snapshot } }, snapshot })
      return
    }

    const world = state.world
    const displayed = state.snapshot
    if (state.status !== 'ready' || !world || !displayed) return
    const last = state.present ?? world.playback.current
    if (snapshot.tick < last.tick) return
    if (reply.append) {
      // A packet already in flight at seek time extends the live edge, not the displayed past.
      if (snapshot.tick === last.tick) return
      const network = reply.reuseRivers && last.weather
        ? { rivers: last.weather.rivers, outlets: last.weather.outlets } : undefined
      const weather = network && snapshot.weather ? { ...snapshot.weather, ...network } : snapshot.weather
      const observations = (snapshot.coastline ?? []).map(frame => network
        ? { ...frame, weather: { ...frame.weather, ...network } } : frame)
      if (reply.recordCoast && weather) {
        // Never keep a reference to the entire snapshot and its accumulated history.
        const { tick, seaLevel, communities, links = [] } = snapshot
        observations.push({
          tick, seaLevel, communities, links, weather, events: [],
          ...(snapshot.crises && { crises: snapshot.crises }),
          ...(snapshot.automation && { automation: snapshot.automation }),
        })
      }
      snapshot = {
        ...snapshot,
        events: snapshot.events.length ? [...last.events, ...snapshot.events] : last.events,
        history: snapshot.history?.length ? [...(last.history ?? []), ...snapshot.history] : last.history,
        coastline: observations.length ? [...(last.coastline ?? []), ...observations] : last.coastline,
        weather,
      }
    }
    replay.append(reply.recording ?? [])
    if (state.present) {
      if (reply.type === 'finished') release(false)
      publish({ ...state, status: reply.type === 'finished' ? 'finished' : state.status, present: snapshot })
      return
    }
    world.playback.current = snapshot
    if (reply.type === 'finished') {
      release(false)
      publish({ ...state, status: 'finished', paused: true, snapshot })
    } else if (state.paused || hidden
      || wholeSeconds(snapshot.tick) !== wholeSeconds(displayed.tick)
      || snapshot.events.length !== displayed.events.length) {
      publish({ ...state, snapshot })
    }
  }

  function start(options: SessionOptions, isHidden: boolean, fresh = false) {
    stopClock()
    replay = new Replay()
    release(true)
    sessionId += 1
    pauseId = 0
    pendingPause = undefined
    hidden = isHidden
    publish({ ...initialState(options), world: state.world })
    try {
      const current = createWorker()
      worker = current
      current.onmessage = ({ data }) => { if (worker === current) receive(data) }
      current.onerror = event => {
        if (worker !== current) return
        event.preventDefault()
        fail(event.message || 'Не удалось запустить симуляцию.')
      }
      current.onmessageerror = () => {
        if (worker === current) fail('Не удалось прочитать ответ симуляции.')
      }
      post({ type: 'start', sessionId, ...options, speed: state.speed, paused: state.paused, hidden, ...(fresh && { fresh }) })
    } catch {
      fail('Не удалось запустить симуляцию.')
    }
  }

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    start,
    seek,
    saveBeforeSwitch,
    dispose() {
      stopClock()
      release(true)
    },
    togglePause() {
      if (state.present && state.world) {
        const paused = !state.paused
        if (paused) {
          updateReplay()
          stopClock()
          if (!state.present) {
            if (state.status === 'ready') pauseLive()
            return
          }
        }
        publish({ ...state, paused, snapshot: state.world.playback.current })
        startClock()
        return
      }
      if (state.status !== 'ready') return
      if (!state.paused) return pauseLive()
      pendingPause = undefined
      publish({ ...state, paused: false })
      post({ type: 'resume', sessionId })
    },
    setSpeed(speed: Speed) {
      if ((!state.present && state.status !== 'ready') || state.speed === speed) return
      updateReplay()
      publish({ ...state, speed })
      post({ type: 'speed', sessionId, speed })
    },
    setHidden(isHidden: boolean) {
      if (hidden === isHidden) return
      updateReplay()
      hidden = isHidden
      if (hidden) stopClock()
      else startClock()
      const snapshot = state.world?.playback.current
      if (hidden && (state.status === 'ready' || state.present) && snapshot && snapshot !== state.snapshot) {
        publish({ ...state, snapshot })
      }
      post({ type: 'visibility', sessionId, hidden })
    },
  }
}
