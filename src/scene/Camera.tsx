import { useFrame, useThree } from '@react-three/fiber'
import { useLayoutEffect, useMemo, useRef, type RefObject } from 'react'
import { MathUtils, Quaternion, Spherical, Vector3 } from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { capturedCity, capturedRoute } from '../sim/cityPower'
import type { CrisisKind, Snapshot } from '../sim/protocol'
import { tickMicros } from '../sim/time'
import type { HistoryPlace } from '../ui/historyView'
import { useView } from '../ui/view'
import type { TribeId, WorldMap } from '../world/types'
import type { ScenePlayback } from './playback'

export const orbitFov = 36
const fieldSlope = Math.tan(MathUtils.degToRad(orbitFov / 2))
const up = new Vector3(0, 1, 0)
const right = new Vector3(1, 0, 0)
// Normal worker packets advance by up to a few ticks even at 4×.
const maximumFocusJump = 1_200_000 / tickMicros
const consequenceDecisions = new Set([
  'evacuation', 'rescue', 'resettled', 'return-home', 'peace', 'restored',
  'automation-evacuation', 'automation-response', 'automation-ferry', 'automation-restored', 'automation-isolated',
])

interface ConsequenceFocus {
  eventId: string
  tick: number
  tribeId: TribeId
  home?: number
  cellId: number
  kind: CrisisKind | 'uprising'
  framing?: 'bridge'
}

export function createConsequenceFocus(initial: Snapshot) {
  let previous = initial
  let active: ConsequenceFocus | undefined
  const causes = new Set<string>()
  return {
    update(snapshot: Snapshot, blocked: boolean) {
      const last = previous
      previous = snapshot
      if (blocked || snapshot.tick < last.tick || snapshot.tick - last.tick > maximumFocusJump) {
        active = undefined
        return
      }
      if (snapshot === last || snapshot.tick === last.tick) return active

      const { automation, crises, events } = snapshot
      const reacting = (focus: ConsequenceFocus, since: number) => {
        if (focus.kind === 'uprising') {
          if (!automation?.uprising || automation.response) return true
        } else {
          const crisis = crises?.find(item => item.eventId === focus.eventId)
          if (!crisis || crisis.phase === 'recovery' || crisis.phase === 'trace') return true
        }
        let start = events.length
        while (start > 0 && events[start - 1].tick >= since) start--
        for (let i = start; i < events.length; i++) {
          const event = events[i]
          if (!event.causeIds.some(id => causes.has(id))) continue
          causes.add(event.id)
          // Give the opening tick its shot even if it already contains a decision.
          if (snapshot.tick > focus.tick && consequenceDecisions.has(event.kind)) return true
        }
        return false
      }

      let next: ConsequenceFocus | undefined
      const uprisingId = automation?.eventId
      const firstCapturedTribe = automation?.blackout[0]
      if (automation?.uprising && !automation.response && !last.automation?.uprising && uprisingId && firstCapturedTribe) {
        const event = events.find(item => item.id === uprisingId)
        if (event?.kind === 'automation-check' && event.tick > last.tick && event.tick <= snapshot.tick) {
          const sites = automation.cities.filter(city => city.home !== undefined && capturedCity(automation, city.tribeId, city.home))
          const site = sites.find(city => city.home === event.cellId) ?? sites.find(city => city.tribeId === firstCapturedTribe)
          const tribeId = site?.tribeId ?? firstCapturedTribe
          const home = site?.home
          const group = snapshot.communities.find(item => item.tribeId === tribeId
            && (home === undefined || item.society?.home === home))
          const bridge = snapshot.links?.some(link => link.mode === 'bridge' && link.closed
            && link.span.includes(event.cellId) && capturedRoute(automation, link))
          next = { eventId: uprisingId, tick: event.tick, tribeId,
            cellId: bridge ? event.cellId : home ?? group?.society?.home ?? group?.cellId ?? event.cellId,
            ...(home !== undefined && { home }),
            kind: 'uprising', ...(bridge && { framing: 'bridge' }) }
        }
      }
      if (!next && active && !reacting(active, Math.max(active.tick, last.tick))) return active
      if (!next) {
        const crisis = crises?.find(item => (item.phase === 'warning' || item.phase === 'impact')
          && item.startedAt > last.tick && item.startedAt <= snapshot.tick
          && !last.crises?.some(old => old.eventId === item.eventId))
        if (crisis) {
          const tick = events.find(item => item.id === crisis.eventId)?.tick ?? crisis.startedAt
          if (tick > last.tick) next = { eventId: crisis.eventId, tick,
            tribeId: crisis.tribeId, cellId: crisis.cellId,
            ...(crisis.home !== undefined && { home: crisis.home }), kind: crisis.kind }
        }
      }
      active = next
      causes.clear()
      if (active) {
        causes.add(active.eventId)
        if (reacting(active, active.tick)) active = undefined
      }
      return active
    },
  }
}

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
}, distanceScale = 1) {
  const { shot, normal, east, north } = follow
  normal.copy(ground).normalize()
  east.crossVectors(Math.abs(normal.y) > 0.99 ? right : up, normal).normalize()
  north.crossVectors(normal, east).normalize()
  const position = shot.position.copy(ground)
    .addScaledVector(normal, 0.19)
    .addScaledVector(east, -0.03)
    .addScaledVector(north, -0.27)

  if (position.length() < minimumRadius) position.setLength(minimumRadius)
  normal.subVectors(position, ground).normalize()
  north.copy(up).addScaledVector(normal, -up.dot(normal)).normalize()
  shot.aim.copy(ground).addScaledVector(north, -0.07 * position.distanceTo(ground) * fieldSlope)
  position.sub(shot.aim).multiplyScalar(distanceScale).add(shot.aim)
  return shot
}

export function Camera({ world, frame, livePlayback, historyCell, historyFraming }: {
  world: WorldMap
  frame: ScenePlayback
  livePlayback: RefObject<Snapshot>
  historyCell?: number
  historyFraming?: HistoryPlace['framing']
}) {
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
  const manualFocus = useRef(false)
  const orbitInteraction = useRef(false)
  const requests = useRef({ focus: focusRequest, orbit: orbitRequest })
  const consequence = useMemo(() => createConsequenceFocus(livePlayback.current), [livePlayback])
  const focusEvent = useRef<string | undefined>(undefined)
  const framedConsequence = useRef(false)
  const restored = useRef(false)
  const liveView = useRef<{
    shot: CameraShot
    target: CameraShot | null
    manual: boolean
    last: Vector3
  } | null>(null)
  const follow = useMemo(() => ({
    shot: orbitShot(0), last: new Vector3(Infinity, Infinity, Infinity),
    normal: new Vector3(), east: new Vector3(), north: new Vector3(), ground: new Vector3(), distanceScale: 1,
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
  const placeWidth = Math.max(1, 0.85 / Math.max(aspect, 0.5))
  const bridgeDistance = 1.85 * placeWidth
  const historyDistance = historyFraming
    ? historyFraming === 'bridge' ? bridgeDistance : 1.3 * placeWidth
    : 1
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
      if (!liveView.current) manualFocus.current = true
    }

    function startOrbit() { orbitInteraction.current = true }
    function endOrbit() { orbitInteraction.current = false }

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
      stopFlight()
      position.makeSafe()
      camera.position.setFromSpherical(position).add(controller.target)
      controller.update()
    }

    const updates = observeManualOrbit(controller, stopFlight)
    orbitUpdates.current = updates
    controller.addEventListener('start', startOrbit)
    controller.addEventListener('end', endOrbit)
    canvas.addEventListener('keydown', keyDown)
    return () => {
      updates.dispose()
      orbitUpdates.current = null
      controller.removeEventListener('start', startOrbit)
      controller.removeEventListener('end', endOrbit)
      orbitInteraction.current = false
      controller.dispose()
      canvas.removeEventListener('keydown', keyDown)
      controls.current = null
    }
  }, [camera, canvas, current, world])

  useLayoutEffect(() => {
    const controller = controls.current
    if (!controller) return
    const changedRequest = requests.current.focus !== focusRequest || requests.current.orbit !== orbitRequest
    requests.current = { focus: focusRequest, orbit: orbitRequest }
    const site = historyCell === undefined ? undefined : world.cells[historyCell]
    if (site) {
      consequence.update(livePlayback.current, true)
      liveView.current ??= {
        shot: { position: camera.position.clone(), aim: controller.target.clone() },
        target: target.current && { position: target.current.position.clone(), aim: target.current.aim.clone() },
        manual: manual.current,
        last: follow.last.clone(),
      }
      const ground = new Vector3(...site.direction).multiplyScalar(1 + Math.max(site.height, world.seaLevel))
      manual.current = false
      target.current = campShot(ground, minimumRadius, follow, historyDistance)
      return
    }

    const saved = liveView.current
    if (saved) {
      consequence.update(livePlayback.current, true)
      focusEvent.current = undefined
      liveView.current = null
      camera.position.copy(saved.shot.position)
      controller.target.copy(saved.shot.aim)
      target.current = saved.target
      manual.current = saved.manual
      follow.last.copy(saved.last)
      orbitUpdates.current?.update()
      camera.updateMatrixWorld()
      restored.current = true
      return
    }

    manual.current = false
    if (changedRequest) {
      manualFocus.current = true
      framedConsequence.current = false
      focusEvent.current = undefined
    }
    follow.last.set(Infinity, Infinity, Infinity)
    target.current = selected ? null : orbitShot(orbit.current)
  }, [camera, consequence, focusRequest, follow, historyCell, historyDistance, livePlayback, minimumRadius, orbitRequest, selected, world])

  useLayoutEffect(() => {
    if (controls.current) controls.current.maxDistance = Math.max(12, orbitDistance * 1.8)
    if (!liveView.current && !selected && !manual.current && !framedConsequence.current) target.current = orbitShot(orbitDistance)
  }, [orbitDistance, selected])

  useLayoutEffect(() => {
    if (!zoomRequest || !controls.current) return
    const center = controls.current.target
    camera.position.sub(center).multiplyScalar(zoomRequest.direction === -1 ? 1 / 1.24 : 1.24).add(center)
    manual.current = true
    target.current = null
    if (!liveView.current) manualFocus.current = true
    controls.current.update()
  }, [camera, zoomRequest])

  useFrame((_, delta) => {
    const controller = controls.current
    if (!controller) return
    const focus = consequence.update(livePlayback.current,
      historyCell !== undefined || manualFocus.current || orbitInteraction.current || selected !== null)
    if (restored.current) {
      restored.current = false
      return
    }

    const newFocus = focus !== undefined && focus.eventId !== focusEvent.current
    if (!focus && focusEvent.current && !liveView.current) target.current = null
    focusEvent.current = focus?.eventId
    const bridgeFocus = focus?.framing === 'bridge'
    const distanceScale = bridgeFocus ? bridgeDistance : 1
    const communities = frame.snapshot.communities
    const group = focus && !bridgeFocus && communities.find(item => item.tribeId === focus.tribeId
      && (focus.home === undefined || item.society?.home === focus.home))
    // Interpolated poses are keyed by tribe. Use the addressed group's cell when that pose is shared.
    const sharedPose = group && focus?.home !== undefined && communities.some(item => item !== group && item.tribeId === group.tribeId)
    const cell = focus && world.cells[group && sharedPose && group.population > 0 ? group.cellId : focus.cellId]
    const ground = !liveView.current && (focus
      ? ((group && !sharedPose && group.population > 0 && frame.poses.get(group.tribeId)?.position)
        || (cell && follow.ground.set(...cell.direction).setLength(1 + Math.max(cell.height, frame.seaLevel))))
      : selected && frame.poses.get(selected)?.position)
    if (!manual.current && ground && (newFocus || !follow.last.equals(ground) || follow.distanceScale !== distanceScale)) {
      if (newFocus) framedConsequence.current = true
      follow.last.copy(ground)
      follow.distanceScale = distanceScale
      target.current = campShot(ground, minimumRadius, follow, distanceScale)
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

    if ((newFocus && !bridgeFocus) || frame.reducedMotion || arrived) {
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
