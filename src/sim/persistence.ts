import type { SimState } from './engine'
import type { Command, Reply, SaveStatus } from './protocol'
import { createGame } from './crossing'
import { createRuntime, type RuntimeCheckpoint } from './runtime'
import { tickMicros } from './time'

interface Checkpoints {
  load(fresh: boolean): Promise<RuntimeCheckpoint | undefined>
  save(state: SimState, carryMicros: number, pauseId?: number, recording?: RuntimeCheckpoint['recording']): Promise<void>
  close(): void
}

// 30 seconds of game time. Every epoch boundary is also a checkpoint.
const saveInterval = 300 * tickMicros

/** Storage belongs to the Worker. Only its status crosses the UI boundary. */
export function createPersistentRuntime(
  send: (reply: Reply) => void,
  open: (seed: string, notify: (status: SaveStatus) => void) => Checkpoints,
  now: () => number,
) {
  let latest = -Infinity
  let store: Checkpoints | undefined
  let loading: Extract<Command, { type: 'start' }> | undefined
  let lastCheckpoint = 0

  const runtime = createRuntime(createGame, reply => {
    const point = reply.type === 'finished' && runtime.current()
    if (point && store) {
      // The client terminates the Worker as soon as it sees "finished".
      const current = store
      void current.save(point.state, point.carryMicros, undefined, runtime.recording()).then(() => {
        if (store === current) send(reply)
      })
      return
    }
    send(reply)
    if (reply.type === 'snapshot') checkpoint(false)
  })

  function checkpoint(force: boolean, pauseId?: number) {
    const point = runtime.current()
    if (!store || !point || point.state.tick >= point.state.endTick) return
    const position = point.state.tick * tickMicros + point.carryMicros
    if (position === lastCheckpoint && pauseId === undefined) return
    if (!force && Math.floor(position / saveInterval) === Math.floor(lastCheckpoint / saveInterval)) return
    lastCheckpoint = position
    void store.save(point.state, point.carryMicros, pauseId, runtime.recording())
  }

  function stop() {
    store?.close()
    store = undefined
    loading = undefined
    runtime.command({ type: 'stop', sessionId: latest }, now())
  }

  async function command(message: Command) {
    const { sessionId } = message
    if (message.type === 'start') {
      if (sessionId <= latest) return
      stop()
      latest = sessionId
      if (message.stock !== null) {
        runtime.command(message, now())
        return
      }

      loading = { ...message }
      const current = open(message.seed, save => {
        if (store === current) send({ type: 'save', sessionId, save })
      })
      store = current
      const restored = await current.load(!!message.fresh)
      if (store !== current || !loading) return
      lastCheckpoint = restored ? restored.state.tick * tickMicros + restored.carryMicros : 0
      runtime.command(loading, now(), restored)
      loading = undefined
      return
    }
    if (sessionId !== latest) return
    if (message.type === 'stop') return stop()
    if (loading) {
      // Controls are disabled while loading, but the tab can still be hidden.
      if (message.type === 'visibility') loading.hidden = message.hidden
      return
    }
    runtime.command(message, now())
    if (message.type === 'pause') checkpoint(true, message.pauseId)
    if (message.type === 'visibility' && message.hidden) checkpoint(true)
  }

  return { command, update: () => runtime.update(now()) }
}
