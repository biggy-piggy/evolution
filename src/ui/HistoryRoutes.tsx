import { useFrame } from '@react-three/fiber'
import { useEffect, useRef } from 'react'
import { BufferGeometry, Color, DoubleSide, Float32BufferAttribute, Mesh, Vector3 } from 'three'
import type { ScenePlayback } from '../scene/playback'
import { activeDetour, connectionAt } from './connectionView'
import type { HistoryPlace } from './historyView'

const trailBase = new Color('#242529')
const trailDash = new Color('#ffd47e')
const dashSpacing = 0.017

export function routeGeometry(frame: ScenePlayback, place: HistoryPlace) {
  const { snapshot, world } = frame
  const positions: number[] = []
  const colors: number[] = []
  const from = new Vector3()
  const to = new Vector3()
  const forward = new Vector3()
  const direction = new Vector3()
  const side = new Vector3()
  const edge = new Vector3()

  function ribbon(before: number[][], after: number[][], color: Color) {
    positions.push(...before[0], ...before[1], ...after[0], ...before[1], ...after[1], ...after[0])
    for (let i = 0; i < 6; i++) colors.push(color.r, color.g, color.b)
  }

  function addPath(path: readonly number[], byWater: boolean) {
    for (let i = 1; i < path.length; i++) {
      const start = world.cells[path[i - 1]]
      const end = world.cells[path[i]]
      if (!start || !end || start === end) continue
      from.set(...start.direction)
      to.set(...end.direction)
      forward.subVectors(to, from)
      const steps = 4 * Math.max(1, Math.round(from.angleTo(to) / dashSpacing))
      let base: number[][] | undefined
      let dash: number[][] | undefined
      for (let step = 0; step <= steps; step++) {
        const t = step / steps
        direction.copy(from).lerp(to, t).normalize()
        const near = t < 0.5 ? start.id : end.id
        const far = t < 0.5 ? end.id : start.id
        const fallback = start.height * (1 - t) + end.height * t
        const height = heightAt(direction)
        if (height <= snapshot.seaLevel && !byWater) {
          base = dash = undefined
          continue
        }
        side.crossVectors(direction, forward).normalize()
        const nextBase = [point(-0.0035, 0.0025), point(0.0035, 0.0025)]
        const nextDash = [point(-0.0014, 0.0032), point(0.0014, 0.0032)]
        if (base) ribbon(base, nextBase, trailBase)
        if (dash && (step % 4 === 2 || step % 4 === 3)) ribbon(dash, nextDash, trailDash)
        base = nextBase
        dash = nextDash

        function heightAt(point: Vector3) {
          const direction = [point.x, point.y, point.z] as const
          return (frame.sample?.(direction, near) ?? frame.sample?.(direction, far))?.height ?? fallback
        }

        function point(offset: number, lift: number) {
          edge.copy(direction).addScaledVector(side, offset).normalize()
          return edge.multiplyScalar(1 + Math.max(heightAt(edge), snapshot.seaLevel) + lift).toArray()
        }
      }
    }
  }

  for (const group of snapshot.communities) {
    const trail = [...group.trail, group.cellId]
    if (group.tribeId === place.tribeId || trail.includes(place.cellId)) addPath(trail, false)
    if (group.tribeId === place.tribeId || group.route.includes(place.cellId)) {
      addPath([group.cellId, ...group.route], group.boats)
    }
  }
  for (const link of snapshot.links ?? []) {
    if (!connectionAt(link, place.cellId)) continue
    const detour = activeDetour(link)
    if (detour) addPath(detour, false)
    else if (!link.closed && link.mode !== 'bridge') {
      addPath(link.path, link.mode === 'ferry')
    }
  }

  return new BufferGeometry()
    .setAttribute('position', new Float32BufferAttribute(positions, 3))
    .setAttribute('color', new Float32BufferAttribute(colors, 3))
}

export function HistoryRoutes({ frame, place }: { frame: ScenePlayback; place: HistoryPlace }) {
  const trail = useRef<Mesh>(null)
  const drawn = useRef<{ snapshot: ScenePlayback['snapshot']; place: HistoryPlace } | null>(null)

  useFrame(() => {
    const route = trail.current
    if (!route || (drawn.current?.snapshot === frame.snapshot && drawn.current.place === place)) return
    route.geometry.dispose()
    route.geometry = routeGeometry(frame, place)
    drawn.current = { snapshot: frame.snapshot, place }
  })

  useEffect(() => {
    const route = trail.current
    return () => route?.geometry.dispose()
  }, [])

  return (
    <mesh ref={trail} name="historical-route">
      <meshBasicMaterial vertexColors side={DoubleSide} toneMapped={false} />
    </mesh>
  )
}
