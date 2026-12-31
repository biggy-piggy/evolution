import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { useLayoutEffect, useMemo, useRef, type RefObject } from 'react'
import type { SceneListener } from '../audio/types'
import { SceneAudio } from '../scene/SceneAudio'
import { Camera, orbitFov } from '../scene/Camera'
import { Planet } from '../scene/Planet'
import { createPlayback, updatePlayback } from '../scene/playback'
import { buildTerrain } from '../scene/terrain'
import type { Snapshot } from '../sim/protocol'
import type { WorldMap } from '../world/types'
import { HistoryRoutes } from './HistoryRoutes'
import type { HistoryPlace } from './historyView'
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

interface WorldSceneProps {
  listener: SceneListener
  world: WorldMap
  markers: RefObject<MarkerElements>
  onContextChange: (lost: boolean) => void
  playback: RefObject<Snapshot>
  historyPlayback: RefObject<Snapshot | null>
  historyPlace?: HistoryPlace
}

const mapKeys = new WeakMap<WorldMap, number>()
let nextMapKey = 0

function mapKey(world: WorldMap) {
  let key = mapKeys.get(world)
  if (key === undefined) {
    key = ++nextMapKey
    mapKeys.set(world, key)
  }
  return key
}

function SceneContent({ listener, world, markers, playback, historyPlayback, historyPlace }: Omit<WorldSceneProps, 'onContextChange'>) {
  const terrain = useMemo(() => buildTerrain(world), [world])
  const frame = useMemo(() => createPlayback(world, playback.current, terrain.sample), [world, playback, terrain])
  const reducedMotion = useRef(false)
  const wasHistorical = useRef(false)

  useLayoutEffect(() => {
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)')
    const update = () => { reducedMotion.current = preference.matches }
    update()
    preference.addEventListener('change', update)
    return () => preference.removeEventListener('change', update)
  }, [])

  useFrame((_, delta) => {
    const archive = historyPlace ? historyPlayback.current : null
    const historical = archive !== null
    const jump = playback.current.tick - frame.snapshot.tick
    const instant = historical || wasHistorical.current || jump < 0 || jump > 12
    updatePlayback(frame, archive ?? playback.current, delta, reducedMotion.current || instant,
      markers.current.event?.dataset.eventCell)
    wasHistorical.current = historical
  }, -3)

  return (
    <>
      <Camera world={world} frame={frame} livePlayback={playback}
        historyCell={historyPlace?.cellId} historyFraming={historyPlace?.framing} />
      <Planet world={world} terrain={terrain} frame={frame} />
      <SceneAudio frame={frame} listener={listener} />
      {historyPlace && <HistoryRoutes frame={frame} place={historyPlace} />}
      <MarkerProjection world={world} elements={markers} frame={frame} />
    </>
  )
}

export function WorldScene({ listener, world, markers, onContextChange, playback, historyPlayback, historyPlace }: WorldSceneProps) {
  return (
    <Canvas
      camera={{ fov: orbitFov, position: [0, 0, 3.8], near: 0.03, far: 100 }}
      dpr={[1, 1.65]}
      frameloop="always"
      gl={{ alpha: true }}
    >
      <ContextEvents onContextChange={onContextChange} />
      <SceneContent listener={listener} key={mapKey(world)} world={world} markers={markers} playback={playback}
        historyPlayback={historyPlayback} historyPlace={historyPlace} />
    </Canvas>
  )
}
