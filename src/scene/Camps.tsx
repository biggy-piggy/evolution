import { useFrame } from '@react-three/fiber'
import { useLayoutEffect, useMemo, useRef } from 'react'
import { AdditiveBlending, Color, DynamicDrawUsage, InstancedMesh, Object3D, Vector3 } from 'three'
import { tribes } from '../world/types'
import type { SceneLight } from './Atmosphere'
import type { Camp, Placement, Walker } from './inhabitants'
import { sculptFlame, sculptHearth, sculptShelter, sculptWalker } from './models'
import { ModelGeometry, Scenery, setPlacement } from './Scenery'
import { SmokeGeometry } from './SceneGeometry'
import { smokeFragment, smokeVertex } from './weatherShaders'

const shelter = sculptShelter()
const hearth = sculptHearth()
const flame = sculptFlame()
const human = sculptWalker(false)
const mammoth = sculptWalker(true)

const glowVertex = `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
}
`
const glowFragment = `
uniform vec2 uClock;
varying vec2 vUv;
void main() {
  float r = length(vUv - 0.5) * 2.0;
  float flicker = 0.89 + 0.08 * sin(uClock.x * 11.0) + 0.03 * sin(uClock.x * 27.0);
  float light = exp(-r * r * 4.0) * (1.0 - smoothstep(0.61, 1.0, r)) * flicker;
  gl_FragColor = vec4(1.22, 0.36 + 0.46 * light, 0.065, light * 0.69);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`

function Walkers({ walkers, animal, light, tints }: {
  walkers: readonly Walker[]; animal: boolean; light: SceneLight; tints?: readonly string[]
}) {
  const mesh = useRef<InstancedMesh>(null)
  const { object, target, tint } = useMemo(() => ({ object: new Object3D(), target: new Vector3(), tint: new Color() }), [])

  useLayoutEffect(() => {
    if (!mesh.current) return
    mesh.current.instanceMatrix.setUsage(DynamicDrawUsage)
    if (!tints) return
    for (let i = 0; i < tints.length; i++) {
      tint.set(tints[i]).lerp(new Color('#fff1dc'), 0.72)
      mesh.current.setColorAt(i, tint)
    }
    if (mesh.current.instanceColor) mesh.current.instanceColor.needsUpdate = true
  }, [tint, tints, walkers])

  useFrame(() => {
    const batch = mesh.current
    if (!batch) return
    const time = light.uClock.value.x
    for (let i = 0; i < walkers.length; i++) {
      const walker = walkers[i]
      const path = walker.route
      const step = ((time * walker.speed + walker.phase) % 1) * path.length
      const segment = Math.floor(step)
      const next = path[(segment + 1) % path.length]
      target.set(...next)
      object.position.set(...path[segment]).lerp(target, step - segment)
      object.up.copy(object.position).normalize()
      object.lookAt(target)
      const stride = Math.sin(time * (animal ? 9 : 13) + i * 1.47)
      object.rotateZ(stride * (animal ? 0.063 : 0.12))
      object.position.addScaledVector(object.up, Math.abs(stride) * walker.size * 0.085)
      object.scale.setScalar(walker.size)
      object.updateMatrix()
      batch.setMatrixAt(i, object.matrix)
    }
    batch.instanceMatrix.needsUpdate = true
  })

  if (!walkers.length) return null
  return (
    <instancedMesh ref={mesh} args={[undefined, undefined, walkers.length]} frustumCulled={false}>
      <ModelGeometry model={animal ? mammoth : human} />
      <meshStandardMaterial vertexColors roughness={0.82} />
    </instancedMesh>
  )
}

function Fires({ fires, light }: { fires: readonly Placement[]; light: SceneLight }) {
  const flames = useRef<InstancedMesh>(null)
  const glow = useRef<InstancedMesh>(null)
  const smoke = useRef<InstancedMesh>(null)
  const object = useMemo(() => new Object3D(), [])
  const spriteSize = 9
  const phases = useMemo(() => Float32Array.from({ length: fires.length * spriteSize },
    (_, i) => ((i % spriteSize) / spriteSize + Math.floor(i / spriteSize) * 0.173) % 1), [fires.length])

  useLayoutEffect(() => {
    const panels = glow.current, wisps = smoke.current
    flames.current?.instanceMatrix.setUsage(DynamicDrawUsage)
    if (!panels || !wisps) return
    for (let i = 0; i < fires.length; i++) {
      setPlacement(object, fires[i])
      for (let j = 0; j < spriteSize; j++) wisps.setMatrixAt(i * spriteSize + j, object.matrix)
      object.position.addScaledVector(object.up, 0.0025)
      object.scale.setScalar(0.072)
      object.rotateX(-Math.PI / 2)
      object.updateMatrix()
      panels.setMatrixAt(i, object.matrix)
    }
    panels.instanceMatrix.needsUpdate = true
    wisps.instanceMatrix.needsUpdate = true
  }, [fires, object])

  useFrame(() => {
    const batch = flames.current
    if (!batch) return
    for (let i = 0; i < fires.length; i++) {
      const fire = fires[i]
      setPlacement(object, fire)
      const time = light.uClock.value.x
      const pulse = Math.sin(time * 16 + i * 0.7) * 0.13 + Math.cos(time * 23 + i * 1.19) * 0.15
      object.scale.x *= 0.72
      object.scale.y *= 0.86 + pulse
      object.scale.z *= 0.72
      object.rotateY(time * 0.84 + i)
      object.updateMatrix()
      batch.setMatrixAt(i, object.matrix)
    }
    batch.instanceMatrix.needsUpdate = true
  })

  if (!fires.length) return null
  return (
    <>
      <instancedMesh ref={flames} name="camp-flames" args={[undefined, undefined, fires.length]} frustumCulled={false}>
        <ModelGeometry model={flame} />
        <meshBasicMaterial vertexColors color="#fff4d2" />
      </instancedMesh>
      <instancedMesh ref={glow} args={[undefined, undefined, fires.length]} frustumCulled={false} renderOrder={1}>
        <planeGeometry />
        <shaderMaterial vertexShader={glowVertex} fragmentShader={glowFragment}
          uniforms={light} transparent depthWrite={false} blending={AdditiveBlending} />
      </instancedMesh>
      <instancedMesh ref={smoke} args={[undefined, undefined, phases.length]} frustumCulled={false} renderOrder={5}>
        <SmokeGeometry phase={phases} />
        <shaderMaterial vertexShader={smokeVertex} fragmentShader={smokeFragment}
          uniforms={light} transparent depthWrite={false} />
      </instancedMesh>
    </>
  )
}

export function Camps({ camps, herd, light }: { camps: readonly Camp[]; herd: readonly Walker[]; light: SceneLight }) {
  const { fires, shelters, people, colors } = useMemo(() => ({
    fires: camps.map(camp => camp.fire),
    shelters: camps.flatMap(camp => camp.shelters),
    people: camps.flatMap(camp => camp.people),
    colors: camps.flatMap(camp => camp.people.map(() => tribes[camp.tribe].color)),
  }), [camps])
  return (
    <>
      <Scenery items={shelters} model={shelter} />
      <Scenery items={fires} model={hearth} />
      <Fires fires={fires} light={light} />
      <Walkers walkers={people} animal={false} light={light} tints={colors} />
      <Walkers walkers={herd} animal light={light} />
    </>
  )
}
