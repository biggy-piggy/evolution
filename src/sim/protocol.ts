import type { TribeId, WorldMap } from '../world/types'

export type Speed = 1 | 2 | 4

export interface Community {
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
  | { type: 'snapshot' | 'finished'; snapshot: Snapshot }
  | { type: 'error'; message: string }
)
