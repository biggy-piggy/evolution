import { useFrame } from '@react-three/fiber'
import { useLayoutEffect, useMemo, useRef } from 'react'
import { DynamicDrawUsage, Frustum, Matrix4, Object3D, Sphere, Vector3, type InstancedMesh } from 'three'
import type { SceneLight } from './Atmosphere'
import type { TrafficLane } from './cityConnections'
import { cityVehicles, ferrySignals } from './cityModels'
import type { ScenePlayback } from './playback'
import { ModelGeometry } from './Scenery'

type Kind = TrafficLane['kind']
const kinds: readonly Kind[] = ['wagon', 'car', 'sail', 'ship', 'ferry']
const sizes = { wagon: 0.008, car: 0.009, sail: 0.014, ship: 0.017, ferry: 0.023 }
const speeds = { wagon: 0.015, car: 0.040, sail: 0.019, ship: 0.026, ferry: 0.031 }

// Transport follows distance along the route and reverses at the terminals.
export function trafficPose(lane: TrafficLane, time: number, vehicle: number, position: Vector3, forward: Vector3) {
  const phase = ((time * speeds[lane.kind] / (2 * lane.length) + lane.phase + vehicle / lane.vehicles) % 1 + 1) % 1
  const outbound = phase <= 0.5
  const distance = (outbound ? phase : 1 - phase) * lane.length * 2
  // Binary search keeps unusually long routes inexpensive to animate.
  let lo = 1, hi = lane.distances.length - 1
  while (lo < hi) {
    const middle = (lo + hi) >>> 1
    if (lane.distances[middle] < distance) lo = middle + 1
    else hi = middle
  }
  const a = lane.points[lo - 1], b = lane.points[lo]
  const t = (distance - lane.distances[lo - 1]) / (lane.distances[lo] - lane.distances[lo - 1])
  position.lerpVectors(a, b, t)
  forward.subVectors(b, a).multiplyScalar(outbound ? 1 : -1).normalize()
}

export function CityTraffic({ lanes, frame, light }: { lanes: readonly TrafficLane[]; frame: ScenePlayback; light: SceneLight }) {
  const batches = useMemo(() => kinds.map(kind => ({ kind, lanes: lanes.filter(lane => lane.kind === kind) })), [lanes])
  return batches.map(({ kind, lanes: paths }) => paths.length > 0 &&
    <Fleet key={kind} kind={kind} lanes={paths} frame={frame} light={light} />)
}

function Fleet({ kind, lanes, frame, light }: { kind: Kind; lanes: readonly TrafficLane[]; frame: ScenePlayback; light: SceneLight }) {
  const ref = useRef<InstancedMesh>(null)
  const signals = useRef<InstancedMesh>(null)
  const ferryTime = useRef(0)
  const prefersReducedMotion = useRef(false)
  const { object, front, target, side, visible, projection, bounds } = useMemo(() => ({
    object: new Object3D(), front: new Vector3(), target: new Vector3(), side: new Vector3(),
    visible: new Frustum(), projection: new Matrix4(), bounds: new Sphere(new Vector3(), 0.036),
  }), [])
  const capacity = lanes.reduce((sum, lane) => sum + lane.vehicles, 0)

  useLayoutEffect(() => {
    ref.current?.instanceMatrix.setUsage(DynamicDrawUsage)
    signals.current?.instanceMatrix.setUsage(DynamicDrawUsage)
  }, [capacity])

  useLayoutEffect(() => {
    if (kind !== 'ferry') return
    // Archive poses are fixed, but the ferry can sail inside the saved moment.
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)')
    const sync = () => { prefersReducedMotion.current = preference.matches }
    sync()
    preference.addEventListener('change', sync)
    return () => preference.removeEventListener('change', sync)
  }, [kind])

  useFrame(({ camera }, delta) => {
    const mesh = ref.current
    if (!mesh) return
    const reduced = kind === 'ferry' ? prefersReducedMotion.current : frame.reducedMotion
    if (kind === 'ferry' && !reduced) ferryTime.current += Math.min(delta, 0.05)
    const time = kind === 'ferry' ? ferryTime.current : reduced ? 0 : light.uClock.value.x
    const afloat = kind === 'sail' || kind === 'ship' || kind === 'ferry'
    visible.setFromProjectionMatrix(projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
    let count = 0
    for (const lane of lanes) {
      for (let i = 0; i < lane.vehicles; i++) {
        trafficPose(lane, time, i, object.position, front)
        object.up.copy(object.position).normalize()
        bounds.center.copy(object.position)
        if (!visible.intersectsSphere(bounds)) continue
        if (afloat) object.position.copy(object.up).multiplyScalar(1 + frame.seaLevel + 0.0016)
        else object.position.addScaledVector(side.crossVectors(object.up, front).normalize(), 0.0015)
        object.lookAt(target.copy(object.position).add(front))
        if (afloat && !reduced) object.rotateZ(Math.sin(time * 1.7 + lane.phase * 21) * 0.048)
        object.scale.setScalar(sizes[kind])
        object.updateMatrix()
        mesh.setMatrixAt(count, object.matrix)
        signals.current?.setMatrixAt(count, object.matrix)
        count++
      }
    }
    publishCount(mesh, count)
    if (signals.current) publishCount(signals.current, count)
  })

  return (
    <>
      <instancedMesh ref={ref} name={`city-${kind}-traffic`} args={[undefined, undefined, capacity]} count={0} frustumCulled={false}>
        <ModelGeometry model={cityVehicles[kind]} />
        <meshStandardMaterial vertexColors roughness={0.69} />
      </instancedMesh>
      {kind === 'ferry' && (
        <instancedMesh ref={signals} name="ferry-signal-lights" args={[undefined, undefined, capacity]} count={0} frustumCulled={false}>
          <ModelGeometry model={ferrySignals} />
          <meshBasicMaterial vertexColors toneMapped={false} />
        </instancedMesh>
      )}
    </>
  )
}

function publishCount(mesh: InstancedMesh, count: number) {
  mesh.count = count
  if (count === 0) return
  mesh.instanceMatrix.clearUpdateRanges()
  mesh.instanceMatrix.addUpdateRange(0, count * 16)
  mesh.instanceMatrix.needsUpdate = true
}
