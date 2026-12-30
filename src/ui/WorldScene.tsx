import { Canvas, useThree } from '@react-three/fiber'
import { useLayoutEffect, type RefObject } from 'react'
import { Camera, orbitFov } from '../scene/Camera'
import { Planet } from '../scene/Planet'
import type { WorldMap } from '../world/types'
import { MarkerProjection } from './MarkerProjection'
import type { MarkerElements } from './WorldMarkers'

export { generateWorld } from '../world/generate'

function ContextEvents({ onContextChange }: { onContextChange: (lost: boolean) => void }) {
  const canvas = useThree(state => state.gl.domElement)

  useLayoutEffect(() => {
    function lost(event: Event) {
      event.preventDefault()
      onContextChange(true)
    }
    function restored() {
      onContextChange(false)
    }

    canvas.addEventListener('webglcontextlost', lost)
    canvas.addEventListener('webglcontextrestored', restored)
    return () => {
      canvas.removeEventListener('webglcontextlost', lost)
      canvas.removeEventListener('webglcontextrestored', restored)
    }
  }, [canvas, onContextChange])

  return null
}

export function WorldScene({ world, markers, onContextChange }: {
  world: WorldMap
  markers: RefObject<MarkerElements>
  onContextChange: (lost: boolean) => void
}) {
  return (
    <Canvas
      camera={{ fov: orbitFov, position: [0, 0, 3.8], near: 0.03, far: 100 }}
      dpr={[1, 1.65]}
      frameloop="always"
      gl={{ alpha: true }}
    >
      <ContextEvents onContextChange={onContextChange} />
      <Camera world={world} />
      <Planet key={world.seed} world={world} />
      <MarkerProjection world={world} elements={markers} />
    </Canvas>
  )
}
