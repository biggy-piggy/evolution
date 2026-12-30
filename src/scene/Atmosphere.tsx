import { useMemo } from 'react'
import { BackSide, Vector2, Vector3 } from 'three'
import type { DataTexture, IUniform } from 'three'
import { randomFor, unit } from './terrain'
import type { Placement } from './inhabitants'
import { surfaceFrame } from './inhabitants'
import { SceneGeometry } from './SceneGeometry'
import { atmosphereFragment, cloudFragment, surfaceVertex } from './weatherShaders'

export type SceneLight = {
  /** Visual time in seconds and sunset strength. */
  readonly uClock: { readonly value: Vector2 }
  readonly uSun: { readonly value: Vector3 }
}

const streakVertex = `
uniform vec2 uClock;
attribute float aPhase;
varying float vOpacity;
void main() {
  float time = fract(aPhase + uClock.x * 2.3);
  vec3 radial = normalize(position);
  vec3 p = position + radial * (0.092 - time * 0.085)
    + vec3(-0.027, 0.0, 0.014) * time;
  vec4 view = viewMatrix * modelMatrix * vec4(p, 1.0);
  vOpacity = smoothstep(0.0, 0.13, time) * (1.0 - smoothstep(0.84, 1.0, time));
  vOpacity *= mix(0.4, 0.16, smoothstep(0.45, 2.6, -view.z));
  gl_Position = projectionMatrix * view;
}
`

const streakFragment = `
varying float vOpacity;
void main() {
  gl_FragColor = vec4(0.37, 0.56, 0.69, vOpacity);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`

function Rain({ seed, patches, light }: { seed: string; patches: readonly Placement[]; light: SceneLight }) {
  const streaks = useMemo(() => {
    const random = randomFor(seed + '/rain')
    const positions: number[] = []
    const phases: number[] = []
    for (const patch of patches) {
      const { east, north } = surfaceFrame(unit(patch.position))
      for (let i = 0; i < 400; i++) {
        const angle = random() * Math.PI * 2
        const reach = Math.sqrt(random()) * patch.size
        const x = Math.cos(angle) * reach
        const z = Math.sin(angle) * reach * 0.58
        const origin = new Vector3(...patch.position)
          .addScaledVector(new Vector3(...east), x)
          .addScaledVector(new Vector3(...north), z)
        const tail = origin.clone().addScaledVector(origin, 0.005 + random() * 0.008)
        tail.x += 0.003
        positions.push(...origin.toArray(), ...tail.toArray())
        const phase = random()
        phases.push(phase, phase)
      }
    }
    return { position: new Float32Array(positions), phase: new Float32Array(phases) }
  }, [patches, seed])

  if (!streaks.phase.length) return null
  return (
    <lineSegments frustumCulled={false} renderOrder={4}>
      <SceneGeometry position={streaks.position} phase={streaks.phase} />
      <shaderMaterial uniforms={light} vertexShader={streakVertex} fragmentShader={streakFragment} transparent depthWrite={false} />
    </lineSegments>
  )
}

const climateDefines = { SIMULATED_CLIMATE: 1 }

export function Atmosphere({ seed, radius, rain, light, climate }: {
  seed: string; radius: number; rain: readonly Placement[]; light: SceneLight
  climate?: IUniform<DataTexture>
}) {
  const uniforms = useMemo(() => {
    const shared = { ...light, uRadius: { value: radius } }
    return {
      halo: { ...shared, uHalo: { value: 1 } },
      haze: { ...shared, uHalo: { value: 0 } },
      clouds: {
        ...shared,
        ...(climate && { uClimate: climate }),
        uSeed: { value: seed === 'eyra' ? 0.7 : randomFor(seed + '/sky')() * 30 },
        uStorm: { value: new Vector3(...(rain.length ? unit(rain[0].position) : [0, 0, 0] as const)) },
      },
    }
  }, [light, radius, rain, seed, climate])

  return (
    <>
      <mesh renderOrder={1}>
        <sphereGeometry args={[radius + 0.169, 96, 64]} />
        <shaderMaterial uniforms={uniforms.halo} vertexShader={surfaceVertex} fragmentShader={atmosphereFragment}
          transparent depthWrite={false} side={BackSide} />
      </mesh>
      <mesh renderOrder={2}>
        <sphereGeometry args={[radius + 0.072, 96, 64]} />
        <shaderMaterial uniforms={uniforms.haze} vertexShader={surfaceVertex} fragmentShader={atmosphereFragment}
          transparent depthWrite={false} />
      </mesh>
      <mesh renderOrder={3}>
        <sphereGeometry args={[radius + 0.16, 96, 64]} />
        <shaderMaterial key={climate ? 'climate' : 'demo'} defines={climate ? climateDefines : undefined} uniforms={uniforms.clouds} vertexShader={surfaceVertex} fragmentShader={cloudFragment}
          transparent depthWrite={false} />
      </mesh>
      {!climate && <Rain seed={seed} patches={rain} light={light} />}
    </>
  )
}
