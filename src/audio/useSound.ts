import { useLayoutEffect, useState } from 'react'
import type { Snapshot } from '../sim/protocol'
import type { SessionState } from '../ui/session'
import { Mixer } from './mixer'
import { createScore } from './score'
import type { Audible, SceneListener } from './types'

const preference = 'evolution-volume'
const defaultVolume = 72

function initialVolume() {
  try {
    const saved = localStorage.getItem(preference)
    if (saved && Number(saved) >= 0 && Number(saved) <= 100) return Number(saved)
  } catch { /* Storage is optional. */ }
  return defaultVolume
}

class Soundscape implements SceneListener {
  private mixer?: Mixer
  private score = createScore()
  private view?: Snapshot
  private session?: number
  private history = false
  private seekId?: number
  private quiet = false
  private volume = 0

  get active() {
    return Boolean(this.view && this.volume && !document.hidden && this.mixer?.context.state === 'running')
  }

  // Construct and resume inside the user gesture, including on iOS.
  start(onFailure: () => void) {
    try {
      this.mixer ??= new Mixer(new AudioContext(), onFailure)
      if (this.view && !document.hidden) this.mixer.resume()
      return true
    } catch {
      return false
    }
  }

  visibility = () => {
    this.mixer?.volume(this.view && !document.hidden ? this.volume / 100 : 0)
  }

  sync(state: SessionState, archive: Snapshot | null, blocked: boolean, volume: number) {
    const { world, snapshot, paused, status } = state
    const history = Boolean(archive)
    const ready = !blocked && (status === 'ready' || status === 'finished')
    const jumped = state.seekId !== this.seekId
    this.seekId = state.seekId
    if (jumped || world?.id !== this.session || history !== this.history) this.mixer?.clear()
    this.session = world?.id
    this.history = history
    this.volume = volume
    this.quiet = history || paused
    this.view = ready ? archive ?? snapshot : undefined
    this.visibility()
    if (!world || !snapshot) return
    const cue = this.score(world.id, snapshot, this.active && !history && !jumped, performance.now() / 1000)
    if (cue) void this.mixer?.play(cue.accents)
  }

  mix(sources: readonly Audible[]) {
    if (this.view) this.mixer?.mix(sources, this.view, this.quiet)
  }

  dispose() {
    this.mixer?.dispose()
    this.mixer = undefined
  }
}

export function useSound(state: SessionState, archive: Snapshot | null, blocked: boolean) {
  const [listener] = useState(() => new Soundscape())
  const [volume, changeVolume] = useState(initialVolume)
  const [last, remember] = useState(volume || defaultVolume)
  const [status, setStatus] = useState<'idle' | 'started' | 'failed'>('idle')
  const failed = status === 'failed'
  const level = status === 'started' ? volume : 0

  useLayoutEffect(() => {
    listener.sync(state, archive, blocked, level)
  }, [listener, state, archive, blocked, level])

  useLayoutEffect(() => {
    document.addEventListener('visibilitychange', listener.visibility)
    return () => {
      document.removeEventListener('visibilitychange', listener.visibility)
      listener.dispose()
    }
  }, [listener])

  function activate() {
    if (listener.active) return
    const ok = listener.start(() => setStatus('failed'))
    setStatus(ok ? 'started' : 'failed')
  }

  function setVolume(value: number) {
    if (value) {
      activate()
      remember(value)
    }
    changeVolume(value)
    try { localStorage.setItem(preference, String(value)) } catch { /* Private browsing. */ }
  }

  return {
    listener, level, failed, setVolume,
    toggle: () => setVolume(level ? 0 : last),
    interact: () => { if (volume && !failed && !blocked) activate() },
  }
}
