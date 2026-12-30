import { useFrame, useThree } from '@react-three/fiber'
import { useLayoutEffect, useMemo, useRef } from 'react'
import { MathUtils, Quaternion, Spherical, Vector3 } from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { useView } from '../ui/view'
import type { WorldMap } from '../world/types'
import type { ScenePlayback } from './playback'

export const orbitFov = 36
const fieldSlope = Math.tan(MathUtils.degToRad(orbitFov / 2))
const up = new Vector3(0, 1, 0)

interface CameraShot {
  position: Vector3
  aim: Vector3
}

function orbitShot(distance: number): CameraShot {
  return { position: new Vector3(0, 0, distance), aim: new Vector3() }
}

export function observeManualOrbit(controls: OrbitControls, onManualChange: () => void) {
  let updating = false
  function change() {
    if (!updating) onManualChange()
  }

  controls.addEventListener('change', change)
  return {
    update() {
      updating = true
      try {
        controls.update()
      } finally {
        updating = false
      }
    },
    dispose() {
      controls.removeEventListener('change', change)
    },
  }
}

function campShot(ground: Vector3, minimumRadius: number, follow: {
  shot: CameraShot; normal: Vector3; east: Vector3; north: Vector3
}) {
  const { shot, normal, east, north } = follow
  normal.copy(ground).normalize()
  east.crossVectors(up, normal).normalize()
  north.crossVectors(normal, east).normalize()
  const position = shot.position.copy(ground)
    .addScaledVector(normal, 0.19)
    .addScaledVector(east, -0.03)
    .addScaledVector(north, -0.27)

  if (position.length() < minimumRadius) position.setLength(minimumRadius)
  normal.subVectors(position, ground).normalize()
  north.copy(up).addScaledVector(normal, -up.dot(normal)).normalize()
  shot.aim.copy(ground).addScaledVector(north, -0.07 * position.distanceTo(ground) * fieldSlope)
  return shot
}

export function Camera({ world, frame }: { world: WorldMap; frame: ScenePlayback }) {
  const camera = useThree(state => state.camera)
  const canvas = useThree(state => state.gl.domElement)
  const { width, height } = useThree(state => state.size)
  const selected = useView(state => state.selected)
  const focusRequest = useView(state => state.focusRequest)
  const orbitRequest = useView(state => state.orbitRequest)
  const zoomRequest = useView(state => state.zoomRequest)
  const controls = useRef<OrbitControls | null>(null)
  const orbitUpdates = useRef<ReturnType<typeof observeManualOrbit> | null>(null)
  const target = useRef<CameraShot | null>(null)
  const manual = useRef(false)
  const follow = useMemo(() => ({
    shot: orbitShot(0), last: new Vector3(Infinity, Infinity, Infinity),
    normal: new Vector3(), east: new Vector3(), north: new Vector3(),
  }), [])
  const current = useMemo(() => new Vector3(), [])
  const destination = useMemo(() => new Vector3(), [])
  const turn = useMemo(() => new Quaternion(), [])
  const fullTurn = useMemo(() => new Quaternion(), [])
  const bounds = useMemo(() => {
    const waterRadius = 1 + world.seaLevel
    let peak = waterRadius
    let rim = waterRadius
    for (const cell of world.cells) {
      const radius = 1 + cell.height
      peak = Math.max(peak, radius)
      if (cell.direction[2] > 0.1 && cell.direction[2] < 0.4) rim = Math.max(rim, radius)
    }
    return { rim, peak }
  }, [world])

  const aspect = width / Math.max(height, 1)
  const framing = aspect < 1 ? 0.99 * aspect : MathUtils.lerp(0.99, 0.90, MathUtils.clamp((aspect - 1) / 0.25, 0, 1))
  const orbitDistance = Math.hypot(bounds.rim, bounds.rim / (fieldSlope * Math.max(framing, 0.01)))
  const minimumRadius = bounds.peak + 0.08
  const orbit = useRef(orbitDistance)
  orbit.current = orbitDistance

  useLayoutEffect(() => {
    const controller = new OrbitControls(camera, canvas)
    controller.enablePan = false
    controller.minDistance = 0.18
    controller.maxDistance = Math.max(12, orbit.current * 1.8)
    controls.current = controller
    camera.position.set(0, 0, orbit.current)
    controller.update()
    camera.updateMatrixWorld()
    canvas.tabIndex = 0
    canvas.setAttribute('role', 'group')
    canvas.setAttribute('aria-label', 'Камера планеты. Стрелки вращают, плюс и минус меняют масштаб')

    function stopFlight() {
      manual.current = true
      target.current = null
    }

    function keyDown(event: KeyboardEvent) {
      const angle = 0.13
      const position = new Spherical().setFromVector3(current.subVectors(camera.position, controller.target))
      switch (event.key) {
        case 'ArrowLeft': position.theta -= angle; break
        case 'ArrowRight': position.theta += angle; break
        case 'ArrowUp': position.phi -= angle; break
        case 'ArrowDown': position.phi += angle; break
        case '+':
        case '=': position.radius /= 1.2; break
        case '-': position.radius *= 1.2; break
        default: return
      }
      event.preventDefault()
      position.makeSafe()
      camera.position.setFromSpherical(position).add(controller.target)
      controller.update()
    }

    const updates = observeManualOrbit(controller, stopFlight)
    orbitUpdates.current = updates
    canvas.addEventListener('keydown', keyDown)
    return () => {
      updates.dispose()
      orbitUpdates.current = null
      controller.dispose()
      canvas.removeEventListener('keydown', keyDown)
      controls.current = null
    }
  }, [camera, canvas, current, world])

  useLayoutEffect(() => {
    manual.current = false
    follow.last.set(Infinity, Infinity, Infinity)
    target.current = selected ? null : orbitShot(orbit.current)
  }, [focusRequest, follow, orbitRequest, selected, world])

  useLayoutEffect(() => {
    if (controls.current) controls.current.maxDistance = Math.max(12, orbitDistance * 1.8)
    if (!selected && !manual.current) target.current = orbitShot(orbitDistance)
  }, [orbitDistance, selected])

  useLayoutEffect(() => {
    if (!zoomRequest || !controls.current) return
    const center = controls.current.target
    camera.position.sub(center).multiplyScalar(zoomRequest.direction === -1 ? 1 / 1.24 : 1.24).add(center)
    controls.current.update()
  }, [camera, zoomRequest])

  useFrame((_, delta) => {
    const controller = controls.current
    if (!controller) return

    const ground = selected && frame.poses.get(selected)?.position
    if (!manual.current && ground && !follow.last.equals(ground)) {
      follow.last.copy(ground)
      target.current = campShot(ground, minimumRadius, follow)
    }
    const goal = target.current
    const distance = camera.position.length()
    if (!goal) {
      if (distance < minimumRadius) {
        camera.position.setLength(minimumRadius)
        orbitUpdates.current?.update()
      }
      return
    }

    const radius = goal.position.length()
    current.copy(camera.position).normalize()
    destination.copy(goal.position).normalize()
    const arrived = camera.position.distanceToSquared(goal.position) < 0.000004
      && controller.target.distanceToSquared(goal.aim) < 0.000004

    if (frame.reducedMotion || arrived) {
      camera.position.copy(goal.position)
      controller.target.copy(goal.aim)
      target.current = null
    } else {
      const step = 1 - Math.exp(-5.5 * delta)
      fullTurn.setFromUnitVectors(current, destination)
      turn.identity().slerp(fullTurn, step)
      camera.position.copy(current.applyQuaternion(turn)).multiplyScalar(MathUtils.lerp(distance, radius, step))
      controller.target.lerp(goal.aim, step)
    }
    orbitUpdates.current?.update()
    camera.updateMatrixWorld()
  }, -2)

  return null
}
