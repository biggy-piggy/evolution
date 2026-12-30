import { useLayoutEffect, useMemo } from 'react'
import { BufferAttribute, BufferGeometry, InstancedBufferAttribute, PlaneGeometry } from 'three'

function OwnedGeometry({ geometry }: { geometry: BufferGeometry }) {
  // Three releases GPU buffers by inspecting the attributes on a disposed
  // geometry. Keep them attached through disposal when a world is replaced.
  useLayoutEffect(() => () => geometry.dispose(), [geometry])
  return <primitive attach="geometry" object={geometry} />
}

interface GeometryData {
  position: Float32Array
  color?: Float32Array
  normal?: Float32Array
  index?: Uint32Array
  depth?: Float32Array
  phase?: Float32Array
  computeNormals?: boolean
}

export function SceneGeometry({ position, color, normal, index, depth, phase, computeNormals }: GeometryData) {
  const geometry = useMemo(() => {
    const next = new BufferGeometry()
    next.setAttribute('position', new BufferAttribute(position, 3))
    if (color) next.setAttribute('color', new BufferAttribute(color, 3))
    if (normal) next.setAttribute('normal', new BufferAttribute(normal, 3))
    if (index) next.setIndex(new BufferAttribute(index, 1))
    if (depth) next.setAttribute('oceanDepth', new BufferAttribute(depth, 1))
    if (phase) next.setAttribute('aPhase', new BufferAttribute(phase, 1))
    if (computeNormals) next.computeVertexNormals()
    return next
  }, [position, color, normal, index, depth, phase, computeNormals])
  return <OwnedGeometry geometry={geometry} />
}

export function SmokeGeometry({ phase }: { phase: Float32Array }) {
  const geometry = useMemo(() => {
    const next = new PlaneGeometry()
    next.setAttribute('aPhase', new InstancedBufferAttribute(phase, 1))
    return next
  }, [phase])
  return <OwnedGeometry geometry={geometry} />
}
