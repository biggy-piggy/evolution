import type { RecordedTick } from './recording'
import type { Biome, TribeId, WorldMap } from '../world/types'

export type Speed = 1 | 2 | 4

export interface Community {
  memory?: SocialMemory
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
  /** Home cells in participant order. A meeting or a landing may be elsewhere. */
  homes?: readonly [number, number]
  /** Addresses at the time of this exchange, in participant order. */
  trade?: { homes: readonly [number, number]; sender: 0 | 1 }
  cellId: number
  reason: string
  causeIds: readonly string[]
  title: string
}

export interface Snapshot extends Consequences {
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

export type SaveStatus =
  | { kind: 'saved' | 'restored'; tick: number; pauseId?: number }
  | { kind: 'warning'; message: string }

export type Command = { sessionId: number } & (
  | { type: 'start'; seed: string; stock: 80 | 10 | null; speed: Speed; paused: boolean; hidden: boolean; fresh?: boolean }
  | { type: 'speed'; speed: Speed }
  | { type: 'pause'; pauseId?: number }
  | { type: 'resume' | 'stop' }
  | { type: 'visibility'; hidden: boolean }
)

export type RuntimeReply = { sessionId: number; recording?: readonly RecordedTick[] } & (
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

export type Reply = RuntimeReply | { type: 'save'; sessionId: number; save: SaveStatus }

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
  nuclear?: 'operating' | 'stopped'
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
  closed?: boolean
  ferryActive?: boolean
  /** Temporary trail used by caravans while the built road remains closed. */
  detour?: readonly number[]
  from: TribeId
  to: TribeId
  /** Consecutive cells from one settlement to the other. */
  path: readonly number[]
  mode: 'trail' | 'road' | 'ferry' | 'bridge'
  trips: number
  /** Incl. both landing cells, empty on a dry route. */
  span: readonly number[]
}

export interface PlaceFrame extends Consequences {
  tick: number
  seaLevel: number
  events: readonly string[]
  communities: readonly Community[]
  links: readonly Connection[]
  weather: ClimateView
}

// Current and archived views share these small, immutable records.
export interface SocialMemory {
  relations: readonly { tribeId: TribeId; trust: number; sourceEventId: string; reason: string }[]
  beliefs: readonly Belief[]
  moodUntil?: number
  moodReason?: string
}

export interface Belief {
  name: string
  cellId: number
  sourceEventId: string
  foundedAt: number
  hospitality: boolean
  reason: string
  practice: string
}

export type CrisisKind = 'earthquake' | 'eruption' | 'tsunami' | 'flood' | 'fire' | 'war' | 'damBreak' | 'plantAccident'
export interface Crisis {
  kind: CrisisKind
  phase: 'warning' | 'impact' | 'recovery' | 'trace'
  eventId: string
  /** Concrete impact, distinct from an earlier warning that started this episode. */
  impactId?: string
  /** Home of the community in danger, which can differ from the epicentre. */
  home?: number
  tribeId: TribeId
  other?: TribeId
  otherHome?: number
  cellId: number
  cells: readonly number[]
  startedAt: number
  until: number
  refuge?: number
  losses?: number
  evacuated?: number
  blackout?: boolean
  forecast?: boolean
}

export type Authority = 'advice' | 'city' | 'defense'
export interface Automation {
  cities: readonly { tribeId: TribeId; home?: number; level: Authority; forecasts: number }[]
  checked: boolean
  level?: Authority
  uprising: boolean
  blackout: readonly TribeId[]
  response?: 'ferry' | 'restored' | 'isolated'
  eventId?: string
}

export interface Consequences {
  crises?: readonly Crisis[]
  automation?: Automation
}
