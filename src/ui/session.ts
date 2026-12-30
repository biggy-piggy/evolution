import type { RefObject } from 'react'
import type { Command, Reply, SaveStatus, Snapshot, Speed } from '../sim/protocol'
import { finalTick, tickMicros } from '../sim/time'
import type { WorldMap } from '../world/types'

export type SessionOptions = { seed: string; stock: 80 | 10 | null }

export function readSession(href: string): SessionOptions {
  const params = new URL(href).searchParams
  if (params.get('scene') === 'eyra') {
    return { seed: 'eyra', stock: params.get('stock') === '10' ? 10 : 80 }
  }
  return { seed: params.get('seed') || 'eyra', stock: null }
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
}

export function createSession(
  createWorker: () => SessionWorker,
  initial: SessionOptions = { seed: 'eyra', stock: null },
) {
  const listeners = new Set<() => void>()
  let sessionId = 0
  let pauseId = 0
  let pendingPause: number | undefined
  let worker: SessionWorker | undefined
  let hidden = false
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
    release(false)
    publish({ ...state, status: 'error', paused: true, error: message })
  }

  function post(command: Command) {
    try {
      worker?.postMessage(command)
    } catch {
      fail('Не удалось передать команду симуляции.')
    }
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
      const finished = snapshot.tick === finalTick
      if (finished) release(false)
      publish({ ...state, status: finished ? 'finished' : 'ready', world: { id: sessionId, map: reply.map, playback: { current: snapshot } }, snapshot })
      return
    }

    const world = state.world
    const displayed = state.snapshot
    if (state.status !== 'ready' || !world || !displayed || snapshot.tick < world.playback.current.tick) return
    if (reply.append) {
      // The HUD can lag by part of a second. Only playback has all prior packets.
      const last = world.playback.current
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
    dispose: () => release(true),
    togglePause() {
      if (state.status !== 'ready') return
      const paused = !state.paused
      pendingPause = paused && state.options.stock === null ? ++pauseId : undefined
      const save = pendingPause && state.save?.kind !== 'warning' ? undefined : state.save
      publish({ ...state, paused, save, snapshot: state.world?.playback.current ?? state.snapshot })
      post(paused ? { type: 'pause', sessionId, ...(pendingPause && { pauseId: pendingPause }) }
        : { type: 'resume', sessionId })
    },
    setSpeed(speed: Speed) {
      if (state.status !== 'ready' || state.speed === speed) return
      publish({ ...state, speed })
      post({ type: 'speed', sessionId, speed })
    },
    setHidden(isHidden: boolean) {
      if (hidden === isHidden) return
      hidden = isHidden
      const snapshot = state.world?.playback.current
      if (hidden && state.status === 'ready' && snapshot && snapshot !== state.snapshot) {
        publish({ ...state, snapshot })
      }
      post({ type: 'visibility', sessionId, hidden })
    },
  }
}
