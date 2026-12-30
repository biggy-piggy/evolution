import { advance, snapshotOf } from './engine'
import type { SimState } from './engine'
import type { Command, Reply, Speed } from './protocol'
import { tickMicros } from './time'

type Start = Extract<Command, { type: 'start' }>

interface Session {
  state: SimState
  speed: Speed
  paused: boolean
  hidden: boolean
  lastUpdate: number
  carry: number
}

export function createRuntime(createGame: (start: Start) => SimState, send: (reply: Reply) => void) {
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
      session.state = advance(session.state, steps)
      send({
        type: session.state.tick === session.state.endTick ? 'finished' : 'snapshot',
        sessionId: latestSessionId,
        snapshot: snapshotOf(session.state),
      })
    } catch (error) {
      reportError(error)
    }
  }

  function command(message: Command, now: number) {
    if (message.type === 'start') {
      if (message.sessionId <= latestSessionId) return
      latestSessionId = message.sessionId
      session = undefined
      try {
        const state = createGame(message)
        session = { state, speed: message.speed, paused: message.paused, hidden: message.hidden, lastUpdate: Math.round(now * 1000), carry: 0 }
        send({ type: 'ready', sessionId: latestSessionId, map: state.map, snapshot: snapshotOf(state) })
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

  return { command, update }
}
