import type { Snapshot } from '../sim/protocol'
import type { Accent } from './score'
import type { Audible, LocalSound } from './types'

const levels = { fire: .31, car: .28, boat: .31, cart: .21, shore: .15, rain: .13, village: .15 }
type Loop = LocalSound | 'air' | 'orbit' | 'dawn'
type Sample = Loop | Accent[0]

interface Voice {
  source: AudioBufferSourceNode
  level: GainNode
  pan: StereoPannerNode
}

function smooth(param: AudioParam, value: number, now: number, seconds: number) {
  param.setTargetAtTime(value, now, seconds)
}

// One track per texture. Two dozen visible cars should not mean two dozen engines at full volume.
export function localMix(sources: readonly Audible[]) {
  const tracks = new Map<LocalSound, { gain: number; leftRight: number; weight: number }>()
  for (const { kind, gain, pan } of sources) {
    if (gain < .01) continue
    const track = tracks.get(kind) ?? { gain: 0, leftRight: 0, weight: 0 }
    track.gain = Math.max(track.gain, gain)
    track.leftRight += pan * gain ** 2
    track.weight += gain ** 2
    tracks.set(kind, track)
  }
  return tracks
}

export class Mixer {
  private readonly master: GainNode
  private readonly samples = new Map<Sample, Promise<AudioBuffer | undefined>>()
  private readonly retryAt = new Map<Sample, number>()
  private readonly loops = new Map<Loop, Voice>()
  private readonly accents = new Set<Voice>()
  private readonly loading = new Set<Loop>()
  private readonly targets = new Map<Loop, { gain: number; pan: number }>()
  private revision = 0
  private duckUntil = 0
  private output = 0
  private resuming = false
  private sleep?: number

  constructor(readonly context: AudioContext, private readonly failed: () => void) {
    const limiter = context.createDynamicsCompressor()
    limiter.threshold.value = -9
    limiter.knee.value = 6
    limiter.ratio.value = 10
    this.master = context.createGain()
    this.master.gain.value = 0
    this.master.connect(limiter).connect(context.destination)
  }

  private sample(name: Sample) {
    if (performance.now() < (this.retryAt.get(name) ?? 0)) return Promise.resolve(undefined)
    let pending = this.samples.get(name)
    if (!pending) {
      // Vite resolves these URLs relative to the build, including Pages subdirectories.
      const url = new URL(`./sounds/${name}.mp3`, import.meta.url)
      pending = fetch(url).then(async response => {
        if (!response.ok) throw new Error('Audio unavailable')
        return this.context.decodeAudioData(await response.arrayBuffer())
      }).catch(() => {
        this.samples.delete(name)
        this.retryAt.set(name, performance.now() + 5000)
        return undefined
      })
      this.samples.set(name, pending)
    }
    return pending
  }

  private voice(buffer: AudioBuffer, gain: number, stereo: number, loop: boolean): Voice {
    const source = this.context.createBufferSource()
    const level = this.context.createGain()
    const pan = this.context.createStereoPanner()
    source.buffer = buffer
    source.loop = loop
    level.gain.value = gain
    pan.pan.value = stereo
    source.connect(level).connect(pan).connect(this.master)
    const voice = { source, level, pan }
    source.onended = () => {
      source.disconnect()
      level.disconnect()
      pan.disconnect()
      this.accents.delete(voice)
    }
    return voice
  }

  private layer(name: Loop, gain: number, pan = 0) {
    const now = this.context.currentTime
    this.targets.set(name, { gain, pan })
    const voice = this.loops.get(name)
    if (!voice) {
      if (gain <= 0 || this.loading.has(name) || performance.now() < (this.retryAt.get(name) ?? 0)) return
      this.loading.add(name)
      void this.sample(name).then(buffer => {
        this.loading.delete(name)
        if (!buffer) return
        const target = this.targets.get(name)
        if (!target?.gain || !this.output) return
        const part = this.voice(buffer, 0, target.pan, true)
        this.loops.set(name, part)
        part.source.start(0, this.context.currentTime % buffer.duration)
        smooth(part.level.gain, target.gain, this.context.currentTime, .35)
      })
      return
    }
    smooth(voice.level.gain, gain, now, gain ? .24 : .13)
    smooth(voice.pan.pan, pan, now, .14)
    if (!gain && voice.level.gain.value < .0001) {
      voice.source.stop()
      this.loops.delete(name)
    }
  }

  mix(sources: readonly Audible[], view: Snapshot, quiet: boolean) {
    if (!this.output) return
    const tracks = localMix(sources)
    let near = 0
    for (const name of Object.keys(levels) as LocalSound[]) {
      const track = tracks.get(name)
      if (track) near = Math.max(near, track.gain)
      this.layer(name, track ? levels[name] * track.gain : 0, track ? .83 * track.leftRight / track.weight : 0)
    }
    const now = this.context.currentTime
    const danger = view.automation?.blackout.length || view.crises?.some(c => c.phase === 'impact')
    const bed = (quiet ? .64 : 1) * (1 - .55 * near) * (now < this.duckUntil ? .36 : danger ? .52 : 1)
    // Independent periods leave stretches of open air between piano phrases, even on pause.
    const bloom = (1 + Math.cos(now * 2 * Math.PI / 137)) / 2
    this.layer('orbit', (.36 - .14 * bloom) * bed)
    this.layer('dawn', .32 * bloom ** 2 * bed * (danger ? 0 : 1))
    this.layer('air', .085 + .07 * near)
  }

  async play(accents: Accent[]) {
    const { context, revision } = this
    const requested = context.currentTime
    const buffers = await Promise.all(accents.map(([name]) => this.sample(name)))
    const now = context.currentTime
    if (revision !== this.revision || !this.output || now - requested > 2 || !buffers.some(Boolean)) return
    this.duckUntil = now + 2.6
    accents.forEach(([, gain, delay = 0, rate = 1, pan = 0], i) => {
      const buffer = buffers[i]
      if (!buffer) return
      const voice = this.voice(buffer, gain, pan, false)
      this.accents.add(voice)
      voice.source.playbackRate.value = rate
      voice.source.start(now + delay)
    })
  }

  clear() {
    this.revision++
    this.duckUntil = 0
    this.targets.clear()
    const now = this.context.currentTime
    for (const voice of this.accents) {
      smooth(voice.level.gain, 0, now, .018)
      voice.source.stop(now + .1)
    }
    this.accents.clear()
    for (const [name, voice] of this.loops) {
      if (!(name in levels)) continue
      smooth(voice.level.gain, 0, now, .012)
      voice.source.stop(now + .08)
      this.loops.delete(name)
    }
  }

  resume() {
    if (this.resuming || this.context.state === 'running') return
    this.resuming = true
    void this.context.resume().catch(() => {
      if (this.context.state !== 'closed') this.failed()
    }).finally(() => { this.resuming = false })
  }

  volume(value: number) {
    if (value === this.output && (value || this.sleep !== undefined || this.context.state === 'suspended')) return
    this.output = value
    window.clearTimeout(this.sleep)
    this.sleep = undefined
    smooth(this.master.gain, value, this.context.currentTime, value ? .06 : .012)
    if (!value) {
      this.clear()
      this.sleep = window.setTimeout(() => {
        this.sleep = undefined
        void this.context.suspend().catch(() => {})
      }, 100)
    } else {
      this.resume()
    }
  }

  dispose() {
    window.clearTimeout(this.sleep)
    this.output = 0
    this.revision++
    void this.context.close().catch(() => {})
  }
}
