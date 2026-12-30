import { useFrame } from '@react-three/fiber'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  AdditiveBlending, Color, DoubleSide, DynamicDrawUsage, Matrix4, Vector3,
  type Group, type InstancedMesh,
} from 'three'
import { buildConsequenceScene, describeConsequences, lanternBob, type ConsequencePart, type ConsequenceShape } from './consequenceScene'
import { seaBand } from './citySites'
import type { ScenePlayback } from './playback'
import { SceneGeometry } from './SceneGeometry'
import type { Terrain } from './terrain'

const opticalVertex = `
varying vec2 vUv;
varying vec3 vTint;
void main() {
  vUv = uv;
  vTint = instanceColor;
  gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
}
`
const opticalFragment = `
varying vec2 vUv;
varying vec3 vTint;
void main() {
  #ifdef SCAN
    float falloff = smoothstep(0.0, 0.16, vUv.y) * mix(0.30, 0.92, pow(vUv.y, 1.45));
    float sweep = 0.90 + 0.10 * sin(vUv.y * 39.0);
    float opacity = falloff * sweep * 0.54;
  #elif defined(REFLECTION)
    vec2 p = (vUv - 0.5) * 2.0;
    float ripple = sin(p.y * 37.0 + p.x * 4.0);
    float spread = p.x + 0.11 * ripple;
    float stem = exp(-spread * spread * 22.0) * (0.50 + 0.5 * smoothstep(-0.4, 0.8, ripple));
    float pool = exp(-dot(p * vec2(1.0, 1.7), p * vec2(1.0, 1.7)) * 5.0);
    float opacity = (stem * 0.50 * exp(-p.y * p.y * 2.5) + pool * 0.37)
      * (1.0 - smoothstep(0.58, 1.0, length(p)));
  #else
    vec2 p = (vUv - 0.5) * 2.0;
    float d = dot(p, p);
    float opacity = (exp(-d * 4.0) * 0.43 + exp(-d * 21.0) * 0.53)
      * (1.0 - smoothstep(0.52, 1.0, d));
  #endif
  gl_FragColor = vec4(vTint, opacity);
  #include <colorspace_fragment>
}
`
const scan = { SCAN: 1 }
const reflection = { REFLECTION: 1 }
const paperFragment = `
varying vec2 vUv;
varying vec3 vTint;
void main() {
  float height = clamp(vUv.y, 0.0, 1.0);
  float center = (height - 0.38) * 2.35;
  float candle = exp(-center * center);
  float fold = 0.84 + 0.16 * sin(vUv.x * 50.2655 - 1.57);
  vec3 honey = mix(vTint * 0.77, vec3(1.0, 0.69, 0.29), candle * 0.72);
  gl_FragColor = vec4(honey * fold, 1.0);
  #include <colorspace_fragment>
}
`
const smokeVertex = `
varying vec3 vNormal;
varying vec3 vView;
varying vec3 vTint;
void main() {
  vec4 point = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
  vNormal = normalMatrix * mat3(instanceMatrix) * normal;
  vView = -point.xyz;
  vTint = instanceColor;
  gl_Position = projectionMatrix * point;
}
`
const smokeFragment = `
varying vec3 vNormal;
varying vec3 vView;
varying vec3 vTint;
void main() {
  float core = smoothstep(0.1, 0.88, dot(normalize(vNormal), normalize(vView)));
  gl_FragColor = vec4(vTint * mix(0.7, 1.25, core), 0.58 * core);
  #include <colorspace_fragment>
}
`

function InstanceBatch({ shape, parts, frame, sea }: {
  shape: ConsequenceShape
  parts: readonly ConsequencePart[]
  frame: ScenePlayback
  sea: number
}) {
  const mesh = useRef<InstancedMesh>(null)
  const batch = useMemo(() => {
    const fixed = parts.filter(part => !part.motion)
    const actors = parts.flatMap(part => {
      const motion = part.motion
      if (!motion) return []
      return [{
        part, motion, up: motion.origin.clone().normalize(),
        travel: motion.destination?.clone().sub(motion.origin),
      }]
    })
    return { fixed, actors }
  }, [parts])
  const scratch = useMemo(() => ({
    transform: new Matrix4(), position: new Vector3(), color: new Color(),
  }), [])
  const clock = useRef({ time: 0, tick: -1, sea: Number.NaN })
  const size = parts.length

  useLayoutEffect(() => {
    const instanced = mesh.current
    if (!instanced) return
    const ordered = [...batch.fixed, ...batch.actors.map(actor => actor.part)]
    for (const [i, part] of ordered.entries()) {
      instanced.setMatrixAt(i, part.matrix)
      instanced.setColorAt(i, scratch.color.setHex(part.tint))
    }
    if (batch.actors.length) instanced.instanceMatrix.setUsage(DynamicDrawUsage)
    instanced.instanceMatrix.clearUpdateRanges()
    instanced.instanceMatrix.addUpdateRange(0, ordered.length * 16)
    instanced.instanceMatrix.needsUpdate = true
    if (instanced.instanceColor) instanced.instanceColor.needsUpdate = true
    instanced.computeBoundingSphere()
    if (instanced.boundingSphere) instanced.boundingSphere.radius += 0.025
    clock.current = { time: 0, tick: -1, sea: Number.NaN }
  }, [batch, scratch])

  useFrame((_, delta) => {
    const instanced = mesh.current
    if (!instanced || !batch.actors.length) return
    const state = clock.current
    const tick = frame.snapshot.tick
    if (frame.reducedMotion && state.tick === tick && state.sea === frame.seaLevel) return
    if (frame.reducedMotion || tick < state.tick || tick - state.tick > 50) state.time = 0
    else state.time += Math.min(delta, 0.05)
    state.sea = frame.seaLevel
    state.tick = tick
    const { transform, position } = scratch

    for (const [index, actor] of batch.actors.entries()) {
      const { part, motion, up, travel } = actor
      const angle = state.time * 2.0 + motion.phase * Math.PI * 2
      position.setFromMatrixPosition(part.matrix)
      if (motion.kind === 'lantern') {
        const bob = frame.reducedMotion || part.shape === 'reflection' ? 0 : Math.sin(angle) * lanternBob
        position.addScaledVector(up, frame.seaLevel - sea + bob)
      } else if (motion.kind === 'drone') {
        position.addScaledVector(up, frame.reducedMotion ? 0 : Math.sin(angle * 0.8) * 0.0040)
      } else if (motion.kind === 'smoke') {
        position.addScaledVector(up, frame.reducedMotion ? 0 : Math.sin(angle * 0.45) * 0.0038)
      } else if (travel) {
        const stride = motion.kind === 'evacuation' ? 0.42 : 0.21
        const progress = (motion.phase + state.time * stride) % 1
        position.addScaledVector(travel, progress)
        if (!frame.reducedMotion) position.addScaledVector(up, Math.abs(Math.sin(angle * 3.5)) * 0.0005)
      }
      instanced.setMatrixAt(batch.fixed.length + index, transform.copy(part.matrix).setPosition(position))
    }
    // R3F may skip the draw while hidden or off-camera, leaving an upload pending.
    if (!instanced.instanceMatrix.updateRanges.length) {
      instanced.instanceMatrix.addUpdateRange(batch.fixed.length * 16, batch.actors.length * 16)
    }
    instanced.instanceMatrix.needsUpdate = true
  })

  const optical = shape === 'glow' || shape === 'beam' || shape === 'reflection'
  return <instancedMesh key={size} ref={mesh} args={[undefined, undefined, size]}
    name={`consequences-${shape}`} renderOrder={optical ? 2 : 0}>
    {shape === 'box' && <boxGeometry />}
    {shape === 'rock' && <icosahedronGeometry args={[0.5, 0]} />}
    {shape === 'column' && <cylinderGeometry args={[0.46, 0.5, 1, 8]} />}
    {shape === 'roof' && <coneGeometry args={[0.7, 1, 4]} />}
    {shape === 'lamp' && <boxGeometry />}
    {(shape === 'glow' || shape === 'reflection') && <planeGeometry />}
    {shape === 'beam' && <coneGeometry args={[0.5, 1, 16, 1, true]} />}
    {shape === 'smoke' && <sphereGeometry args={[0.5, 10, 7]} />}
    {shape === 'paper' && <cylinderGeometry args={[0.42, 0.5, 1, 8]} />}
    {optical
      ? <shaderMaterial vertexShader={opticalVertex} fragmentShader={opticalFragment}
        defines={shape === 'beam' ? scan : shape === 'reflection' ? reflection : undefined} depthWrite={false} transparent
        blending={AdditiveBlending} side={DoubleSide} forceSinglePass />
      : shape === 'paper' ? <shaderMaterial vertexShader={opticalVertex} fragmentShader={paperFragment} />
      : shape === 'smoke' ? <shaderMaterial vertexShader={smokeVertex} fragmentShader={smokeFragment}
        depthWrite={false} transparent />
      : shape === 'lamp' ? <meshBasicMaterial toneMapped={false} />
        : <meshStandardMaterial roughness={0.88} />}
  </instancedMesh>
}

export function Consequences({ frame, terrain }: { frame: ScenePlayback; terrain: Terrain }) {
  const group = useRef<Group>(null)
  const [layout, setLayout] = useState<ReturnType<typeof readLayout>>(() => readLayout(frame, terrain))
  const pending = useRef(layout.key)
  const last = useRef(frame.snapshot)
  const batches = useMemo(() => {
    const result = new Map<ConsequenceShape, ConsequencePart[]>()
    for (const part of layout.scene?.parts ?? []) {
      const batch = result.get(part.shape)
      if (batch) batch.push(part)
      else result.set(part.shape, [part])
    }
    return result
  }, [layout])
  const surface = useMemo(() => ({
    positions: Float32Array.from(layout.scene?.surfaces.positions ?? []),
    colors: Float32Array.from(layout.scene?.surfaces.colors ?? []),
  }), [layout])

  useFrame(() => {
    if (last.current !== frame.snapshot) {
      last.current = frame.snapshot
      const next = readLayout(frame, terrain, pending.current)
      if (next.key !== pending.current) {
        pending.current = next.key
        setLayout(next)
      }
    }
    // Hide the previous layout if React is still committing the new historical frame.
    if (group.current) group.current.visible = layout.key === pending.current
  }, -1)

  return <group name="consequences" ref={group} visible={layout.key === pending.current}>
    {surface.positions.length > 0 && <mesh name="consequences-surface">
      <SceneGeometry position={surface.positions} color={surface.colors} />
      <meshBasicMaterial vertexColors side={DoubleSide} />
    </mesh>}
    {[...batches].map(([shape, parts]) => <InstanceBatch key={shape}
      shape={shape} parts={parts} frame={frame} sea={layout.sea} />)}
  </group>
}

function readLayout(frame: ScenePlayback, terrain: Terrain, previous?: string) {
  const snapshot = frame.snapshot
  const view = describeConsequences(snapshot)
  // Geometry changes in small tide bands. Floating lanterns track the interpolated sea every frame.
  const sea = Math.floor((snapshot.seaLevel + 1e-8) / 0.0015) * 0.0015
  const deckSea = view.links.some(link => link.mode === 'bridge') ? seaBand(snapshot.seaLevel) : sea
  const empty = !view.beliefs.length && !view.crises.length && !view.links.length && !view.isolatedSites.length
  const key = empty ? '' : JSON.stringify([sea, deckSea, view])
  const scene = key && key !== previous ? buildConsequenceScene(frame.world, terrain.sample, view, sea, deckSea) : undefined
  return { key, sea, scene }
}
