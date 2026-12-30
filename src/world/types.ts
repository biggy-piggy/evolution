export type TribeId = 'aru' | 'neya' | 'toro' | 'kai' | 'siv'
export type Biome = 'ocean' | 'shallow' | 'beach' | 'grass' | 'forest' | 'desert' | 'rock' | 'snow'
export type Direction = readonly [number, number, number]
export type Face = readonly [number, number, number]

export const tribes = {
  aru: { name: 'Ару', emblem: 'sun', color: '#ffc629' },
  neya: { name: 'Нэя', emblem: 'wave', color: '#28e2d5' },
  toro: { name: 'Торо', emblem: 'flame', color: '#ff7957' },
  kai: { name: 'Кай', emblem: 'mountain', color: '#be83ee' },
  siv: { name: 'Сив', emblem: 'feather', color: '#67aaff' },
} as const satisfies Record<TribeId, { name: string; emblem: string; color: string }>

export interface Cell {
  readonly id: number
  /** Unit sphere, with Y up and the starting hemisphere facing +Z. */
  readonly direction: Direction
  /** Add to 1 to obtain the surface radius. */
  readonly height: number
  readonly moisture: number
  readonly biome: Biome
  readonly freshWater: boolean
  readonly food: number
  readonly neighbors: readonly number[]
  /** Adjacent downhill cell receiving runoff. Null at sinks and in seawater. */
  readonly downstream: number | null
  /** Visible river or its inland terminus. */
  readonly river?: boolean
  /** Exposed sandstone for the material at and around the mesas. */
  readonly geology?: 'red-sandstone'
}

export interface CampStart {
  readonly tribeId: TribeId
  readonly cellId: number
}

export interface WorldMap {
  readonly seed: string
  readonly generatorVersion: number
  readonly seaLevel: number
  readonly cells: readonly Cell[]
  readonly starts: readonly CampStart[]
  /** Outward-wound cell indices covering the full sphere, including the seabed. */
  readonly faces: readonly Face[]
  readonly usedFallback: boolean
}
