export type LocalSound = 'fire' | 'car' | 'cart' | 'boat' | 'shore' | 'village' | 'rain'

export interface Audible {
  kind: LocalSound
  gain: number
  pan: number
}

export interface SceneListener {
  readonly active: boolean
  mix(sources: readonly Audible[]): void
}
