import type { Biome, TribeId, WorldMap } from '../world/types'

export type Speed = 1 | 2 | 4

export interface Community {
  society?: Society
  tribeId: TribeId
  cellId: number
  nextCellId: number | null
  progress: number
  trail: readonly number[]
  route: readonly number[]
  boats: boolean
  population: number
  food: number
  mood: string
  goal: string
  reason: string
}

export interface StoryEvent {
  id: string
  tick: number
  kind: string
  participants: readonly TribeId[]
  cellId: number
  reason: string
  causeIds: readonly string[]
  title: string
}

export interface Snapshot {
  weather?: ClimateView
  links?: readonly Connection[]
  history?: readonly PlaceFrame[]
  /** One shared frame per shoreline change outside the main timeline. */
  coastline?: readonly PlaceFrame[]
  tick: number
  seaLevel: number
  communities: readonly Community[]
  events: readonly StoryEvent[]
}

export type Command = { sessionId: number } & (
  | { type: 'start'; seed: string; stock: 80 | 10 | null; speed: Speed; paused: boolean; hidden: boolean }
  | { type: 'speed'; speed: Speed }
  | { type: 'pause' | 'resume' | 'stop' }
  | { type: 'visibility'; hidden: boolean }
)

export type Reply = { sessionId: number } & (
  | { type: 'ready'; map: WorldMap; snapshot: Snapshot }
  | {
    type: 'snapshot' | 'finished'
    snapshot: Snapshot
    append?: true
    /** Restore the previous river network for the live and intermediate coastal frames. */
    reuseRivers?: true
    /** The last coastal observation is this snapshot itself. */
    recordCoast?: true
  }
  | { type: 'error'; message: string }
)

export interface Weather {
  /** Temperature in °C, precipitation and snow cover normalized to [0,1]. */
  temperature: number
  rain: number
  snow: number
}

export interface ClimateView extends Weather {
  ice: number
  regions: readonly (Weather & { cellId: number })[]
  /** Cells on the current watercourses, not the coast. */
  rivers: readonly number[]
  /** Immediate downstream cell for each river. Null denotes a basin. */
  outlets?: readonly (number | null)[]
}

export type Skill = 'tools' | 'fire' | 'shelter' | 'boats' | 'farming' | 'herding'
  | 'storage' | 'trade' | 'engineering' | 'power' | 'transport'
export type Building = 'camp' | 'hearth' | 'hut' | 'field' | 'pasture' | 'granary' | 'village'
  | 'port' | 'town' | 'canal' | 'dam' | 'plant' | 'city'
export interface Waterwork {
  source: number
  outlet: number
  canal: boolean
  dam: boolean
}
export interface Society {
  home: number
  ancestry: readonly TribeId[]
  mergedInto?: TribeId
  skills: readonly Skill[]
  buildings: readonly Building[]
  generation: number
  endurance: number
  /** Normalized biological adaptation, independent of the calendar. */
  adaptation: number
  port?: number
  waterworks?: Pick<Waterwork, 'source' | 'outlet'>
  trips: number
  local: Weather & { biome: Biome; freshWater: boolean; food: number }
}
export interface Connection {
  from: TribeId
  to: TribeId
  /** Consecutive cells from one settlement to the other. */
  path: readonly number[]
  mode: 'trail' | 'road' | 'ferry' | 'bridge'
  trips: number
  /** Incl. both landing cells, empty on a dry route. */
  span: readonly number[]
}

export interface PlaceFrame {
  tick: number
  seaLevel: number
  events: readonly string[]
  communities: readonly Community[]
  links: readonly Connection[]
  weather: ClimateView
}
