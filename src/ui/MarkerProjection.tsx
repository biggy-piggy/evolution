import { useFrame } from '@react-three/fiber'
import { useMemo, type RefObject } from 'react'
import { Matrix4, Mesh, Quaternion, Ray, Sphere, Vector3 } from 'three'
import type { ScenePlayback } from '../scene/playback'
import type { WorldMap } from '../world/types'
import { markerPositions, type ScreenRect } from './markerLayout'
import { buildTerrainOcclusion } from './terrainOcclusion'
import type { MarkerElements } from './WorldMarkers'

export function MarkerProjection({ world, elements, frame }: {
  world: WorldMap; elements: RefObject<MarkerElements>; frame: ScenePlayback
}) {
  const anchors = useMemo(() => world.starts.flatMap(({ tribeId, cellId }) => {
    const cell = world.cells[cellId]
    return cell ? [{ tribeId, point: new Vector3(...cell.direction).multiplyScalar(1 + cell.height + 0.02) }] : []
  }), [world])

  const coast = useMemo(() => {
    let point: Vector3 | null = null
    let best = Infinity
    for (const cell of world.cells) {
      const [x, y, z] = cell.direction
      if (z < 0.7 || cell.height <= world.seaLevel || cell.height > world.seaLevel + 0.02) continue
      const score = Math.hypot(x - 0.05, y + 0.08)
      if (score >= best) continue
      best = score
      point = new Vector3(x, y, z).multiplyScalar(1 + cell.height + 0.012)
    }
    return point
  }, [world])

  const water = useMemo(() => new Sphere(new Vector3(), 1 + world.seaLevel), [world])
  const scratch = useMemo(() => ({
    projected: new Vector3(),
    toPoint: new Vector3(),
    intersection: new Vector3(),
    ray: new Ray(),
    previous: new Vector3(Infinity, Infinity, Infinity),
    rotation: new Quaternion(),
    near: undefined as boolean | undefined,
    width: 0,
    height: 0,
    dawn: false,
    event: null as HTMLElement | null,
    eventCell: undefined as ScenePlayback['eventCell'],
    frameVersion: -1,
    snapshot: null as ScenePlayback['snapshot'] | null,
    presentGroups: [] as boolean[],
    markerPoint: new Vector3(),
    eventPoint: new Vector3(),
    layoutVersion: -1,
    mesh: null as Mesh | null,
    geometry: null as Mesh['geometry'] | null,
    position: null as ReturnType<Mesh['geometry']['getAttribute']> | null,
    index: null as ReturnType<Mesh['geometry']['getIndex']>,
    positionVersion: -1,
    indexVersion: -1,
    blocksRay: null as ReturnType<typeof buildTerrainOcclusion>,
    terrainMatrix: new Matrix4(),
    terrainInverse: new Matrix4(),
    localOrigin: new Vector3(),
    localTarget: new Vector3(),
    obstacleRects: [] as ScreenRect[],
    eventBounds: null as ScreenRect | null,
  }), [world])

  useFrame(({ camera, scene, size }) => {
    const { viewport, event, layoutVersion } = elements.current
    const { width, height } = size
    const dawn = event?.dataset.dawn === 'true'
    const eventCell = frame.eventCell
    const eventChanged = event !== scratch.event || dawn !== scratch.dawn || eventCell !== scratch.eventCell
    let groupsChanged = false
    if (scratch.snapshot !== frame.snapshot) {
      const groups = anchors.map(({ tribeId }) => frame.snapshot.communities.some(group => group.tribeId === tribeId))
      groupsChanged = groups.some((present, index) => present !== scratch.presentGroups[index])
      scratch.presentGroups = groups
      scratch.snapshot = frame.snapshot
    }
    const object = scene.getObjectByName('terrain')
    const mesh = object instanceof Mesh ? object : null
    const geometry = mesh?.geometry ?? null
    const position = geometry?.getAttribute('position') ?? null
    const index = geometry?.getIndex() ?? null
    const positionVersion = position ? ('data' in position ? position.data.version : position.version) : -1
    const indexVersion = index?.version ?? -1
    const geometryChanged = geometry !== scratch.geometry || position !== scratch.position || index !== scratch.index
      || positionVersion !== scratch.positionVersion || indexVersion !== scratch.indexVersion
    if (geometryChanged) {
      scratch.geometry = geometry
      scratch.position = position
      scratch.index = index
      scratch.positionVersion = positionVersion
      scratch.indexVersion = indexVersion
      scratch.blocksRay = geometry && buildTerrainOcclusion(geometry)
    }

    mesh?.updateWorldMatrix(true, false)
    const transformChanged = mesh !== scratch.mesh || (mesh !== null && !scratch.terrainMatrix.equals(mesh.matrixWorld))
    if (transformChanged) {
      scratch.mesh = mesh
      if (mesh) {
        scratch.terrainMatrix.copy(mesh.matrixWorld)
        scratch.terrainInverse.copy(mesh.matrixWorld).invert()
      }
    }

    const layoutChanged = scratch.width !== width || scratch.height !== height || scratch.layoutVersion !== layoutVersion
    if (!geometryChanged && !transformChanged && !layoutChanged && !eventChanged && !groupsChanged && scratch.frameVersion === frame.version
      && scratch.previous.equals(camera.position) && scratch.rotation.equals(camera.quaternion)) return

    const near = camera.position.lengthSq() < 2.6 ** 2
    if (scratch.near !== near) {
      scratch.near = near
      viewport?.toggleAttribute('data-near', near)
    }
    scratch.previous.copy(camera.position)
    scratch.rotation.copy(camera.quaternion)
    scratch.width = width
    scratch.height = height
    scratch.dawn = dawn
    scratch.event = event
    scratch.eventCell = eventCell
    scratch.frameVersion = frame.version
    water.radius = 1 + frame.seaLevel
    scratch.layoutVersion = layoutVersion

    if (layoutChanged || eventChanged) {
      const origin = viewport?.getBoundingClientRect()
      if (origin && viewport) {
        function relative(bounds: DOMRect, origin: DOMRect): ScreenRect {
          return {
            left: bounds.left - origin.left,
            top: bounds.top - origin.top,
            right: bounds.right - origin.left,
            bottom: bounds.bottom - origin.top,
          }
        }
        if (layoutChanged) {
          scratch.obstacleRects = Array.from(viewport.querySelectorAll('[data-marker-obstacle]'), panel =>
            relative(panel.getBoundingClientRect(), origin))
        }
        const panel = event?.closest('[data-marker-obstacle]') ?? event
        scratch.eventBounds = panel && (dawn || eventCell) ? relative(panel.getBoundingClientRect(), origin) : null
      } else {
        scratch.eventBounds = null
      }
    }
    camera.updateMatrixWorld()
    scratch.localOrigin.copy(camera.position).applyMatrix4(scratch.terrainInverse)

    function project(point: Vector3) {
      const screen = scratch.projected.copy(point).project(camera)
      if (Math.abs(screen.z) >= 1) return null
      return { x: (screen.x + 1) * width / 2, y: (1 - screen.y) * height / 2 }
    }

    function isOccluded(point: Vector3) {
      const direction = scratch.toPoint.subVectors(point, camera.position)
      const distance = direction.length()
      if (distance === 0) return false
      scratch.ray.set(camera.position, direction.divideScalar(distance))
      const hit = scratch.ray.intersectSphere(water, scratch.intersection)
      if (hit && hit.distanceToSquared(camera.position) < distance * distance) return true
      scratch.localTarget.copy(point).applyMatrix4(scratch.terrainInverse)
      return scratch.blocksRay?.(scratch.localOrigin, scratch.localTarget) ?? false
    }

    const active = []
    for (const [index, { tribeId, point: start }] of anchors.entries()) {
      const pose = scratch.presentGroups[index] ? frame.poses.get(tribeId) : undefined
      const point = pose ? scratch.markerPoint.copy(pose.position).addScaledVector(pose.direction, 0.02) : start
      const marker = elements.current.camps.get(tribeId)
      if (!marker) continue

      const stem = elements.current.stems.get(tribeId)
      const screen = project(point)
      const close = camera.position.distanceToSquared(point) < 0.55 ** 2
      if (screen) {
        marker.style.setProperty('--marker-x', `${screen.x}px`)
        marker.style.setProperty('--marker-y', `${screen.y}px`)
      }
      const inside = screen && screen.x >= 0 && screen.x < width && screen.y >= 0 && screen.y < height
      if (!inside || close || isOccluded(point)) {
        marker.hidden = true
        stem?.setAttribute('visibility', 'hidden')
      } else {
        active.push({ screen, marker, stem })
      }
    }
    const preferredStem = width <= 900 || width / height <= 1.2 ? 15 : Math.min(39, Math.max(15, height * 0.038))
    const centers = markerPositions(active.map(marker => marker.screen), width, height, preferredStem, scratch.obstacleRects)
    active.forEach(({ screen, marker, stem }, index) => {
      const center = centers[index]
      marker.hidden = center === null
      if (!center) {
        stem?.setAttribute('visibility', 'hidden')
        return
      }
      marker.style.setProperty('--marker-offset-x', `${center.x - screen.x}px`)
      marker.style.setProperty('--marker-offset-y', `${center.y - screen.y}px`)
      if (stem) {
        stem.setAttribute('x1', String(screen.x))
        stem.setAttribute('y1', String(screen.y))
        stem.setAttribute('x2', String(center.x))
        stem.setAttribute('y2', String(center.y))
        stem.setAttribute('visibility', 'visible')
      }
    })

    const line = elements.current.line
    if (line) {
      const anchor = eventCell ? scratch.eventPoint.set(...eventCell.direction)
        .multiplyScalar(1 + Math.max(eventCell.height, frame.seaLevel) + 0.012) : dawn ? coast : null
      const screen = anchor && project(anchor)
      const inside = screen && screen.x >= 0 && screen.x < width && screen.y >= 0 && screen.y < height
      const eventBounds = scratch.eventBounds
      if (!eventBounds || !anchor || !inside || width < 1050 || isOccluded(anchor)) {
        line.setAttribute('visibility', 'hidden')
      } else {
        const x = eventBounds.left - 12
        const y = eventBounds.top + 24
        line.setAttribute('points', `${screen.x},${screen.y} ${x - 40},${y} ${x},${y}`)
        line.setAttribute('visibility', 'visible')
      }
    }
  }, -1)

  return null
}
