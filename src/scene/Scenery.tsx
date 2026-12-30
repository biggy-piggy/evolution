import { useCallback, useLayoutEffect, useRef } from 'react'
import { Color, InstancedMesh, Object3D, Vector3 } from 'three'
import type { MeshStandardMaterial } from 'three'
import type { SceneLight } from './Atmosphere'
import type { Placement } from './inhabitants'
import type { Model } from './models'
import { SceneGeometry } from './SceneGeometry'

const y = new Vector3(0, 1, 0)

export function setPlacement(object: Object3D, item: Placement) {
  object.position.set(...item.position)
  object.quaternion.setFromUnitVectors(y, object.up.set(...item.up))
  object.rotateY(item.yaw)
  object.scale.setScalar(item.size)
  object.updateMatrix()
}

export function ModelGeometry({ model }: { model: Model }) {
  return <SceneGeometry position={model.position} color={model.color} computeNormals />
}

const movingCanopy = () => 'wind-in-canopy'
const rigidModel = () => 'rigid-scenery'

export function Scenery({ model, items, wind }: { model: Model; items: readonly Placement[]; wind?: SceneLight }) {
  const mesh = useRef<InstancedMesh>(null)
  const breeze = useCallback<MeshStandardMaterial['onBeforeCompile']>(shader => {
    if (!wind) return
    shader.uniforms.uClock = wind.uClock
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform vec2 uClock;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
float aboveRoot = max(position.y - 0.27, 0.0);
float branchWave = sin(uClock.x * 2.24 + instanceMatrix[3].x * 93.0 + instanceMatrix[3].z * 44.0);
transformed.x += branchWave * 0.14 * aboveRoot * aboveRoot;
transformed.z += cos(uClock.x * 2.02 + instanceMatrix[3].y * 51.0) * 0.09 * aboveRoot * aboveRoot;
`)
  }, [wind])
  useLayoutEffect(() => {
    if (!mesh.current) return
    const object = new Object3D()
    const shade = new Color()
    for (let i = 0; i < items.length; i++) {
      const item = items[i]
      setPlacement(object, item)
      mesh.current.setMatrixAt(i, object.matrix)
      mesh.current.setColorAt(i, shade.setRGB(item.shade, item.shade, item.shade))
    }
    mesh.current.instanceMatrix.needsUpdate = true
    if (mesh.current.instanceColor) mesh.current.instanceColor.needsUpdate = true
    mesh.current.computeBoundingSphere()
  }, [items])

  if (!items.length) return null
  return (
    <instancedMesh ref={mesh} args={[undefined, undefined, items.length]}>
      <ModelGeometry model={model} />
      <meshStandardMaterial vertexColors roughness={0.92} onBeforeCompile={breeze}
        customProgramCacheKey={wind ? movingCanopy : rigidModel} />
    </instancedMesh>
  )
}

const shadowVertex = `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
}
`
const shadowFragment = `
varying vec2 vUv;
void main() {
  vec2 p = (vUv - 0.5) * 2.0;
  float r = length(p);
  float shadow = exp(-dot(p, p) * 3.2) * (1.0 - smoothstep(0.54, 1.0, r));
  gl_FragColor = vec4(0.045, 0.035, 0.025, shadow * 0.43);
  #include <colorspace_fragment>
}
`

export function ContactShadows({ groups }: { groups: readonly (readonly Placement[])[] }) {
  const mesh = useRef<InstancedMesh>(null)
  const count = groups.reduce((total, items) => total + items.length, 0)

  useLayoutEffect(() => {
    const batch = mesh.current
    if (!batch) return
    const object = new Object3D()
    const offset = new Vector3()
    const cast = new Vector3(0.74, -0.61, -0.42)
    let i = 0
    for (const items of groups) {
      for (const item of items) {
        setPlacement(object, item)
        offset.copy(cast).addScaledVector(object.up, -cast.dot(object.up))
        object.position.addScaledVector(object.up, 0.00105).addScaledVector(offset, item.size * 0.31)
        object.quaternion.setFromUnitVectors(y, object.up)
        object.rotateY(Math.atan2(offset.x, offset.z))
        object.rotateX(-Math.PI / 2)
        object.scale.set(item.size * 1.16, item.size * 1.84, 1)
        object.updateMatrix()
        batch.setMatrixAt(i++, object.matrix)
      }
    }
    batch.instanceMatrix.needsUpdate = true
    batch.computeBoundingSphere()
  }, [groups])

  if (!count) return null
  return (
    <instancedMesh ref={mesh} args={[undefined, undefined, count]} renderOrder={0}>
      <planeGeometry />
      <shaderMaterial vertexShader={shadowVertex} fragmentShader={shadowFragment} transparent depthWrite={false} />
    </instancedMesh>
  )
}
