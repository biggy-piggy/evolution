import { advance, snapshotOf } from './engine'
import type { SimState } from './engine'
import type { Command, RuntimeReply, Speed } from './protocol'
import { recordTick, type RecordedTick } from './recording'
import { tickMicros } from './time'

type Start = Extract<Command, { type: 'start' }>

export interface RuntimeCheckpoint {
  state: SimState
  /** Elapsed simulation time within the current tick, already scaled by speed. */
  carryMicros: number
  recording?: readonly RecordedTick[]
}

interface Session {
  state: SimState
  speed: Speed
  paused: boolean
  hidden: boolean
  lastUpdate: number
  carry: number
  recording: RecordedTick[]
}

export function createRuntime(createGame: (start: Start) => SimState, send: (reply: RuntimeReply) => void) {
  let latestSessionId = -Infinity
  let session: Session | undefined

  function reportError(error: unknown) {
    session = undefined
    send({
      type: 'error',
      sessionId: latestSessionId,
      message: error instanceof Error ? error.message : 'Не удалось рассчитать мир.',
    })
  }

  function update(now: number) {
    if (!session) return
    const nowMicros = Math.round(now * 1000)
    const elapsed = Math.max(0, nowMicros - session.lastUpdate)
    session.lastUpdate = nowMicros
    if (session.paused || session.hidden || session.state.tick >= session.state.endTick) return

    session.carry += elapsed * session.speed
    const steps = Math.floor(session.carry / tickMicros)
    if (steps === 0) return
    session.carry -= steps * tickMicros

    try {
      const previous = session.state
      const recording: RecordedTick[] = []
      session.state = advance(previous, steps, (next, prior) => recording.push(recordTick(next, prior)))
      session.recording.push(...recording)
      const snapshot = snapshotOf(session.state)
      // A packet can span several milestones, e.g. after a long frame.
      const append = previous.history !== undefined
      let reuseRivers = false
      let recordCoast = false
      if (append) {
        snapshot.events = snapshot.events.slice(previous.events.length)
        snapshot.history = snapshot.history?.slice(previous.history?.length)
        const coast = snapshot.coastline
        recordCoast = coast?.at(-1)?.tick === snapshot.tick
        snapshot.coastline = coast?.slice(previous.coastline?.length ?? 0, recordCoast ? -1 : undefined)
        const last = previous.weather
        reuseRivers = !!(snapshot.weather && last
          && snapshot.weather.rivers === last.rivers && snapshot.weather.outlets === last.outlets
          && !snapshot.coastline?.some(row => row.weather.rivers !== last.rivers || row.weather.outlets !== last.outlets))
        if (reuseRivers && snapshot.weather) {
          snapshot.weather = { ...snapshot.weather, rivers: [], outlets: undefined }
          snapshot.coastline = snapshot.coastline?.map(frame => ({
            ...frame, weather: { ...frame.weather, rivers: [], outlets: undefined },
          }))
        }
      }
      send({
        type: session.state.tick === session.state.endTick ? 'finished' : 'snapshot',
        sessionId: latestSessionId,
        snapshot, recording,
        ...(append && { append: true as const }),
        ...(reuseRivers && { reuseRivers: true as const }),
        ...(recordCoast && { recordCoast: true as const }),
      })
    } catch (error) {
      reportError(error)
    }
  }

  function command(message: Command, now: number, restored?: RuntimeCheckpoint) {
    if (message.type === 'start') {
      if (message.sessionId <= latestSessionId) return
      latestSessionId = message.sessionId
      session = undefined
      try {
        const state = restored?.state ?? createGame(message)
        const recording = restored?.recording ?? [recordTick(state)]
        session = {
          recording: recording.slice(),
          state, speed: message.speed, paused: message.paused, hidden: message.hidden,
          lastUpdate: Math.round(now * 1000), carry: restored?.carryMicros ?? 0,
        }
        send({ type: 'ready', sessionId: latestSessionId, map: state.geography ?? state.map, snapshot: snapshotOf(state), recording })
      } catch (error) {
        reportError(error)
      }
      return
    }

    if (!session || message.sessionId !== latestSessionId) return
    if (message.type === 'stop') {
      session = undefined
      return
    }
    update(now)
    if (!session) return

    switch (message.type) {
      case 'speed': session.speed = message.speed; break
      case 'pause': session.paused = true; break
      case 'resume': session.paused = false; break
      case 'visibility': session.hidden = message.hidden; break
    }
  }

  function current(): RuntimeCheckpoint | undefined {
    if (!session) return
    const { state, carry } = session
    return { state, carryMicros: state.tick < state.endTick ? carry : 0 }
  }

  return { command, update, current, recording: () => session?.recording.slice() }
}
