import type { Snapshot } from '../sim/protocol'

type Effect = 'knock' | 'light' | 'bridge' | 'horn' | 'tide' | 'thunder' | 'embers' | 'machine'
export type Accent = [effect: Effect, volume: number, delay?: number, pitch?: number, pan?: number]
interface Cue {
  priority: number
  accents: Accent[]
}

// Two strokes on the hull. The ferry answers the original signal from the opposite bank.
const signal: Accent[] = [['knock', .54, 0, 1, -.45], ['knock', .46, .42, .90, -.39]]
const answer: Accent[] = [['knock', .36, 1.24, 1, .52], ['knock', .3, 1.66, .90, .45]]

const cues = {
  skill: { priority: 1, accents: [['knock', .24, 0, 1.65]] },
  meeting: { priority: 1, accents: [['knock', .33, 0, 1.19, -.3], ['knock', .3, .61, 1, .3]] },
  hearth: { priority: 2, accents: [['embers', .26], ['light', .13, .52, 1.35]] },
  crossing: { priority: 2, accents: [['light', .24, 0, .83]] },
  city: { priority: 2, accents: [['bridge', .21, 0, 1.44], ['light', .22, .6, 1.18]] },
  warning: { priority: 2, accents: [['thunder', .24, 0, .8]] },
  flood: { priority: 3, accents: [['tide', .43]] },
  quake: { priority: 3, accents: [['thunder', .55], ['bridge', .19, 1, .7]] },
  fire: { priority: 3, accents: [['embers', .42, 0, .7], ['thunder', .36, .12]] },
  lights: { priority: 4, accents: [...signal, ...answer] },
  rescue: { priority: 4, accents: [['light', .32], ['light', .16, 1.2, 1.5, .42]] },
  bridge: { priority: 4, accents: [['bridge', .58], ['light', .24, .69, .94]] },
  blackout: { priority: 5, accents: [['machine', .65], ['bridge', .33, 2.1, .7]] },
  ferry: { priority: 6, accents: [...signal, ...answer, ['horn', .35, 2.15]] },
  restored: { priority: 6, accents: [['bridge', .35, 0, 1.4], ['light', .41, .5]] },
  isolated: { priority: 6, accents: [['machine', .32, 0, .83], ['knock', .28, 2.6, .76]] },
  peace: { priority: 6, accents: [['light', .3, 0, .88], ['light', .15, 1.6, 1.32]] },
} satisfies Record<string, Cue>

type Theme = keyof typeof cues
const themes = new Map<string, Theme>([
  ['learn-tools', 'skill'], ['learn-fire', 'hearth'], ['build-village', 'meeting'], ['build-city', 'city'],
  ['exchange', 'meeting'], ['joint-trade', 'meeting'], ['crossing', 'crossing'], ['bridge', 'bridge'],
  ['lights', 'lights'], ['rescue', 'rescue'], ['peace', 'rescue'], ['resettled', 'crossing'],
  ['warning', 'warning'], ['war-threat', 'warning'], ['flood', 'flood'], ['tsunami', 'flood'],
  ['damBreak', 'flood'], ['earthquake', 'quake'], ['eruption', 'quake'], ['war', 'quake'],
  ['plantAccident', 'blackout'], ['fire', 'fire'],
  ['automation-ferry', 'ferry'], ['automation-isolated', 'isolated'], ['automation-restored', 'restored'],
  ['automation-peace', 'peace'], ['finished', 'peace'],
])

// The live log is append-only within a world. Never queue a backlog during a fast-forward.
export function createScore() {
  let world: number | undefined
  let cursor = 0
  let previous: Cue | undefined
  let lastTime = -Infinity
  const lastPlayed = new Map<Theme, number>()
  return (id: number, snapshot: Snapshot, audible: boolean, now: number): Cue | undefined => {
    const { events, automation } = snapshot
    const start = cursor
    cursor = events.length
    if (world !== id || start > cursor) {
      world = id
      lastPlayed.clear()
      lastTime = -Infinity
      return
    }
    if (!audible || cursor === start) return

    let best: Theme | undefined
    for (let i = start; i < cursor; i++) {
      const { kind, causeIds } = events[i]
      // Only a response based on a remembered rescue uses the lights.
      const relit = kind === 'automation-response'
        && events.some(event => event.kind === 'rescue' && causeIds.includes(event.id))
      const theme = kind === 'automation-check'
        ? automation?.uprising ? 'blackout' : undefined
        : relit ? 'lights' : themes.get(kind)
      if (!theme) continue
      const { priority } = cues[theme]
      if (now - (lastPlayed.get(theme) ?? -Infinity) < (priority < 3 ? 24 : 5)) continue
      // At 4× the rescue follows the signal in 4.2s. Keep both halves of that story.
      const reply = kind === 'rescue' && previous === cues.lights
      if (previous && priority < 5 && !reply && now - lastTime < (priority > previous.priority ? .6 : 5)) continue
      if (!best || priority > cues[best].priority) best = theme
    }
    if (!best) return
    lastPlayed.set(best, now)
    lastTime = now
    previous = cues[best]
    return previous
  }
}
