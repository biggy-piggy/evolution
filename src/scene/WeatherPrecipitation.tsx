import { useMemo } from 'react'
import type { DataTexture, IUniform, Vector2 } from 'three'
import type { WorldMap } from '../world/types'
import type { SceneLight } from './Atmosphere'
import { surfaceFrame } from './inhabitants'
import { SceneGeometry } from './SceneGeometry'
import { add, dot, randomFor, scale, unit, type Terrain, type Vec3 } from './terrain'
import { precipitationFragment, precipitationVertex } from './weatherShaders'

function patchParticles(world: WorldMap, terrain: Terrain, centers: readonly number[]) {
  const rain: number[] = [], rainPhase: number[] = [], tails: number[] = []
  const snow: number[] = [], snowPhase: number[] = []
  for (const id of centers) {
    const center = world.cells[id]
    if (!center) continue
    const random = randomFor(world.seed + '/weather/' + id)
    const { east, north } = surfaceFrame(center.direction)
    for (let i = 0; i < 460; i++) {
      const angle = random() * Math.PI * 2
      const reach = Math.sqrt(random()) * 0.157
      const n = unit(add(center.direction, add(scale(east, Math.cos(angle) * reach), scale(north, Math.sin(angle) * reach))))
      const floor = groundPoint(world, terrain, n, id)
      if (!floor) continue
      const phase = random()
      rain.push(...floor, ...floor)
      rainPhase.push(phase, phase)
      tails.push(0, 0.006 + random() * 0.012)
      if (i % 2 === 0) {
        snow.push(...floor)
        snowPhase.push(phase)
      }
    }
  }
  return {
    rain: new Float32Array(rain), rainPhase: new Float32Array(rainPhase), tails: new Float32Array(tails),
    snow: new Float32Array(snow), snowPhase: new Float32Array(snowPhase),
  }
}

function groundPoint(world: WorldMap, terrain: Terrain, n: Vec3, id: number) {
  let nearest = world.cells[id]
  let similarity = dot(nearest.direction, n)
  for (;;) {
    let next = nearest
    for (const neighbor of nearest.neighbors) {
      const cell = world.cells[neighbor]
      const score = dot(cell.direction, n)
      if (score <= similarity) continue
      next = cell
      similarity = score
    }
    if (next === nearest) break
    nearest = next
  }
  return terrain.sample(n, nearest.id)?.position
}

const snowDefines = { SNOWFALL: 1 }

export function WeatherPrecipitation({ world, terrain, centers, light, atlas, sea }: {
  world: WorldMap; terrain: Terrain; centers: readonly number[]; light: SceneLight
  atlas: IUniform<DataTexture>; sea: IUniform<Vector2>
}) {
  const particles = useMemo(() => patchParticles(world, terrain, centers), [world, terrain, centers])
  const uniforms = useMemo(() => ({ uClock: light.uClock, uClimate: atlas, uSea: sea }), [light, atlas, sea])
  if (!particles.rain.length) return null
  return (
    <>
      <lineSegments frustumCulled={false} renderOrder={4}>
        <SceneGeometry position={particles.rain} phase={particles.rainPhase} depth={particles.tails} />
        <shaderMaterial uniforms={uniforms} vertexShader={precipitationVertex} fragmentShader={precipitationFragment}
          transparent depthWrite={false} />
      </lineSegments>
      <points frustumCulled={false} renderOrder={4}>
        <SceneGeometry position={particles.snow} phase={particles.snowPhase} />
        <shaderMaterial uniforms={uniforms} defines={snowDefines} vertexShader={precipitationVertex}
          fragmentShader={precipitationFragment} transparent depthWrite={false} />
      </points>
    </>
  )
}
