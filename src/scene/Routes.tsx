import { useFrame } from '@react-three/fiber'
import { useLayoutEffect, useMemo, useRef } from 'react'
import {
  AdditiveBlending, BufferAttribute, BufferGeometry, Color, DoubleSide, DynamicDrawUsage,
  type InstancedMesh, MathUtils, type Mesh, type MeshBasicMaterial, Object3D, type ShaderMaterial, Vector3,
} from 'three'
import { useView } from '../ui/view'
import { tribes, type Cell, type TribeId } from '../world/types'
import type { SceneLight } from './Atmosphere'
import { sculptCanoe, sculptFlame, sculptWalker } from './models'
import { aruPath, landingSurface, roundedTrailPoint, type ScenePlayback } from './playback'
import { ModelGeometry } from './Scenery'

const walker = sculptWalker(false)
const canoe = sculptCanoe()
const flame = sculptFlame()
const north = new Vector3(0, 1, 0)
const pale = new Color('#fff3bc')
const amber = new Color('#ffca58')
const aqua = new Color('#7ff5e7')
const dashLength = 0.015
const walkersPerGroup = 5
const boatsPerGroup = 3
const beaconCount = 5

const glowVertex = `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
}
`
const glowFragment = `
uniform float uGain;
varying vec2 vUv;
void main() {
  float r = length(vUv - 0.5) * 2.0;
  float glow = exp(-r * r * 5.5) * (1.0 - smoothstep(0.65, 1.0, r));
  gl_FragColor = vec4(1.0, 0.53, 0.14, glow * uGain);
  #include <colorspace_fragment>
}
`

const trailVertex = `
attribute vec3 aCenter;
attribute vec2 aDash;
varying vec2 vDash;
varying float vOrbit;
void main() {
  vec3 center = (modelMatrix * vec4(aCenter, 1.0)).xyz;
  vOrbit = smoothstep(0.42, 2.45, length(cameraPosition - center));
  vDash = aDash;
  vec3 ground = mix(aCenter, position, mix(0.27, 1.0, vOrbit));
  gl_Position = projectionMatrix * modelViewMatrix * vec4(ground, 1.0);
}
`
const trailFragment = `
varying vec2 vDash;
varying float vOrbit;
void main() {
  float cap = mix(0.13, 0.32, vOrbit);
  float tip = max(0.0, abs(vDash.x - 0.5) - 0.5 + cap) / cap;
  float edge = length(vec2(tip, vDash.y));
  if (edge > 1.0) discard;
  vec3 gold = mix(vec3(1.0, 0.60, 0.19), vec3(1.0, 0.93, 0.68), 1.0 - smoothstep(0.53, 1.0, edge));
  gl_FragColor = vec4(gold, 1.0);
  #include <colorspace_fragment>
}
`

function Trail({ frame }: { frame: ScenePlayback }) {
  const selected = useView(state => state.selected)
  const mesh = useRef<Mesh>(null)
  const trail = useMemo(() => ({
    geometry: new BufferGeometry(), previous: [] as number[], snapshot: null as ScenePlayback['snapshot'] | null,
    tribe: null as TribeId | null,
  }), [frame])

  useLayoutEffect(() => () => trail.geometry.dispose(), [trail])

  useFrame(() => {
    const tribe = frame.snapshot.weather ? selected : 'aru'
    if (!mesh.current || (trail.snapshot === frame.snapshot && trail.tribe === tribe)) return
    trail.snapshot = frame.snapshot
    trail.tribe = tribe
    const group = frame.snapshot.communities.find(community => community.tribeId === tribe)
    const urban = frame.snapshot.weather && group?.society?.buildings.includes('town')
    const path = group ? urban ? aruPath({ ...group, trail: [] }) : aruPath(group) : []
    if (path.length === trail.previous.length && path.every((id, i) => id === trail.previous[i])) return
    trail.previous = path

    const positions: number[] = []
    const centers: number[] = []
    const local: number[] = []
    const { world, sample } = frame
    const waypoints = path.map(id => world.cells[id])
    const directions = waypoints.map(cell => cell && new Vector3(...cell.direction))
    const middle = new Vector3()
    const offsetPoint = new Vector3()
    const side = new Vector3()
    const forward = new Vector3()
    const indices = [0, 2, 1, 1, 2, 3]
    for (let i = 1; i < path.length; i++) {
      const start = waypoints[i - 1], end = waypoints[i]
      const from = directions[i - 1], to = directions[i]
      if (!from || !to) continue
      const previous = directions[i - 2], following = directions[i + 1]
      const spacing = Math.max(1, Math.round(from.angleTo(to) / dashLength))
      for (let dash = 0; dash < spacing; dash++) {
        const a = (dash + 0.21) / spacing
        const b = (dash + 0.79) / spacing
        let last = crossSection(a)
        for (let slice = 1; slice <= 3; slice++) {
          const u = slice / 3
          const next = crossSection(a + (b - a) * u)
          const corners = [last.left, last.right, next.left, next.right]
          for (const index of indices) {
            positions.push(...corners[index])
            centers.push(...(index < 2 ? last.center : next.center))
            local.push(index < 2 ? (slice - 1) / 3 : u, index % 2 === 0 ? -1 : 1)
          }
          last = next
        }
      }

      function crossSection(t: number) {
        roundedTrailPoint(middle, from, to, t, previous, following)
        roundedTrailPoint(forward, from, to, Math.min(1, t + 0.002), previous, following)
        side.crossVectors(middle, forward).normalize()
        return { center: drape(0), left: drape(-0.0032), right: drape(0.0032) }

        function drape(offset: number) {
          const n = offsetPoint.copy(middle).addScaledVector(side, offset).normalize()
          const direction = [n.x, n.y, n.z] as const
          const near = t < 0.5 ? start : end
          const far = t < 0.5 ? end : start
          const surface = sample?.(direction, near.id) ?? sample?.(direction, far.id)
          const height = surface?.height ?? start.height + (end.height - start.height) * t
          return n.multiplyScalar(1 + height + 0.0016).toArray()
        }
      }
    }

    const { geometry } = trail
    const count = positions.length / 3
    if (count > (geometry.getAttribute('position')?.count ?? 0)) {
      geometry.dispose()
      const capacity = Math.max(count * 2, 900)
      geometry.setAttribute('position', trailAttribute(capacity, 3))
      geometry.setAttribute('aCenter', trailAttribute(capacity, 3))
      geometry.setAttribute('aDash', trailAttribute(capacity, 2))
    }
    if (count) {
      write('position', positions)
      write('aCenter', centers)
      write('aDash', local)
    }
    geometry.setDrawRange(0, count)
    mesh.current.visible = count > 0

    function write(name: string, values: number[]) {
      const attribute = geometry.getAttribute(name) as BufferAttribute
      attribute.array.set(values)
      attribute.clearUpdateRanges()
      attribute.addUpdateRange(0, values.length)
      attribute.needsUpdate = true
    }
  })

  return (
    <mesh ref={mesh} name="aru-trail" visible={false} frustumCulled={false}>
      <primitive attach="geometry" object={trail.geometry} />
      <shaderMaterial side={DoubleSide} vertexShader={trailVertex} fragmentShader={trailFragment} />
    </mesh>
  )
}

function trailAttribute(capacity: number, itemSize: number) {
  return new BufferAttribute(new Float32Array(capacity * itemSize), itemSize).setUsage(DynamicDrawUsage)
}

function Travellers({ frame, light }: { frame: ScenePlayback; light: SceneLight }) {
  const walkers = useRef<InstancedMesh>(null)
  const boats = useRef<InstancedMesh>(null)
  const { object, front, side, aim, colors, landingColors, homes } = useMemo(() => ({
    object: new Object3D(), front: new Vector3(), side: new Vector3(), aim: new Vector3(),
    colors: new Map(frame.world.starts.map(({ tribeId }) => [tribeId, new Color(tribes[tribeId].color).lerp(pale, 0.42)])),
    landingColors: new Map(frame.world.starts.map(({ tribeId }) => [
      tribeId, new Color(tribes[tribeId].color).lerp(new Color('#ffffff'), 0.16).multiplyScalar(1.65),
    ])),
    homes: new Map(frame.world.starts.map(({ tribeId, cellId }) => [tribeId, cellId])),
  }), [frame])

  useLayoutEffect(() => {
    walkers.current?.instanceMatrix.setUsage(DynamicDrawUsage)
    boats.current?.instanceMatrix.setUsage(DynamicDrawUsage)
  }, [])

  useFrame(() => {
    const people = walkers.current
    const fleet = boats.current
    if (!people || !fleet) return
    if (frame.snapshot.weather) {
      people.visible = fleet.visible = false
      return
    }
    let onFoot = 0
    let afloat = 0
    const time = light.uClock.value.x
    const groups = frame.snapshot.communities
    for (const [index, community] of groups.entries()) {
      const pose = frame.poses.get(community.tribeId)
      if (!pose || (!community.boats && community.nextCellId === null && community.cellId === homes.get(community.tribeId))) continue

      const { position, direction, forward } = pose
      side.crossVectors(direction, forward)
      if (side.lengthSq() < 0.001) side.crossVectors(direction, north)
      if (side.lengthSq() < 0.001) side.set(1, 0, 0)
      side.normalize()
      front.crossVectors(side, direction).normalize()

      if (community.boats) {
        // Captain and passengers on the same segment occupy one fleet.
        const embarked = groups.some((group, i) => i < index && group.boats && group.cellId === community.cellId
          && group.nextCellId === community.nextCellId && group.progress === community.progress)
        if (embarked) continue
        for (let i = 0; i < boatsPerGroup; i++) {
          const wave = Math.sin(time * 3.5 + i * 1.9)
          object.position.copy(position).addScaledVector(side, (i - 1) * 0.016)
            .addScaledVector(front, -i * 0.013).normalize()
          object.up.copy(object.position)
          object.position.multiplyScalar(position.length() + 0.0011 + wave * 0.00055)
          object.lookAt(aim.copy(object.position).add(front))
          object.rotateZ(wave * 0.11)
          object.scale.setScalar(0.013)
          object.updateMatrix()
          fleet.setMatrixAt(afloat++, object.matrix)
        }
      } else {
        const sharedLanding = pose.sharedStop ? frame.world.cells[community.cellId] : undefined
        const rescued = sharedLanding !== undefined && sharedLanding === frame.rescueCell
        const spacing = sharedLanding ? 0.56 : 1
        const tint = (rescued ? landingColors : colors).get(community.tribeId) ?? pale
        for (let i = 0; i < walkersPerGroup; i++) {
          const stride = community.nextCellId !== null ? Math.sin(time * 12 + i * 1.47) : 0
          const sway = i === 0 ? 0 : (i % 2 === 0 ? 1 : -1) * (0.004 + i * 0.0012)
          const look = object.position.copy(direction).addScaledVector(side, sway * spacing)
            .addScaledVector(front, -i * 0.006 * spacing).normalize()
          let ground = sharedLanding ? landingSurface(frame, look, sharedLanding)
            : frame.sample?.([look.x, look.y, look.z], community.cellId)
          if (sharedLanding) {
            for (let attempt = 0; attempt < 3 && (!ground || ground.height <= frame.seaLevel); attempt++) {
              look.lerp(direction, 0.5).normalize()
              ground = landingSurface(frame, look, sharedLanding)
            }
            if (!ground || ground.height <= frame.seaLevel) {
              look.copy(direction)
              ground = undefined
            }
          }
          object.up.copy(look)
          object.position.multiplyScalar((ground ? 1 + ground.height : position.length()) + 0.0008 + Math.abs(stride) * 0.0011)
          object.lookAt(aim.copy(object.position).add(front))
          object.rotateZ(stride * 0.18)
          object.scale.setScalar((rescued ? 0.012 : 0.0095) - i * 0.0004)
          object.updateMatrix()
          people.setColorAt(onFoot, tint)
          people.setMatrixAt(onFoot++, object.matrix)
        }
      }
    }
    people.count = onFoot
    fleet.count = afloat
    people.visible = onFoot > 0
    fleet.visible = afloat > 0
    if (onFoot) {
      people.instanceMatrix.needsUpdate = true
      if (people.instanceColor) people.instanceColor.needsUpdate = true
    }
    if (afloat) fleet.instanceMatrix.needsUpdate = true
  })

  return (
    <>
      <instancedMesh ref={walkers} name="travellers" args={[undefined, undefined, frame.poses.size * walkersPerGroup]}
        visible={false} frustumCulled={false}>
        <ModelGeometry model={walker} />
        <meshStandardMaterial vertexColors roughness={0.84} />
      </instancedMesh>
      <instancedMesh ref={boats} name="rescue-boats" args={[undefined, undefined, frame.poses.size * boatsPerGroup]}
        visible={false} frustumCulled={false}>
        <ModelGeometry model={canoe} />
        <meshStandardMaterial vertexColors roughness={0.7} />
      </instancedMesh>
    </>
  )
}

function EventLights({ frame, light }: { frame: ScenePlayback; light: SceneLight }) {
  const ring = useRef<Mesh<BufferGeometry, MeshBasicMaterial>>(null)
  const fires = useRef<InstancedMesh>(null)
  const glow = useRef<InstancedMesh<BufferGeometry, ShaderMaterial>>(null)
  const haloUniforms = useMemo(() => ({ uGain: { value: 0.82 } }), [])
  const scratch = useMemo(() => ({
    direction: new Vector3(), side: new Vector3(), normal: new Vector3(), object: new Object3D(),
    shoreTangent: new Vector3(),
    shoreward: new Vector3(),
    rescueCell: undefined as Cell | undefined,
  }), [])

  useLayoutEffect(() => {
    fires.current?.instanceMatrix.setUsage(DynamicDrawUsage)
    glow.current?.instanceMatrix.setUsage(DynamicDrawUsage)
  }, [])

  useFrame(({ camera }) => {
    const { world, eventCell, rescueCell } = frame
    const circle = ring.current
    const beacons = fires.current
    const halos = glow.current
    if (!circle || !beacons || !halos) return

    const { direction, shoreTangent, shoreward, normal, object } = scratch
    if (scratch.rescueCell !== rescueCell) {
      scratch.rescueCell = rescueCell
      if (rescueCell) {
        const channel = rescueCell.neighbors.map(id => world.cells[id])
          .reduce<Cell | undefined>((lowest, cell) => !lowest || cell.height < lowest.height ? cell : lowest, undefined)
        direction.set(...rescueCell.direction)
        const across = channel ? scratch.side.set(...channel.direction) : north
        shoreTangent.crossVectors(direction, across).normalize()
        shoreward.crossVectors(shoreTangent, direction).normalize()
      }
    }

    const time = light.uClock.value.x
    circle.visible = eventCell !== undefined
    if (eventCell) {
      direction.set(...eventCell.direction)
      const radius = 1 + Math.max(eventCell.height, frame.seaLevel)
      circle.position.copy(direction).multiplyScalar(radius + 0.005)
      circle.quaternion.setFromUnitVectors(normal.set(0, 0, 1), direction)
      circle.scale.setScalar(1 + Math.sin(time * 2.6) * 0.14)
      circle.material.color.copy(eventCell === rescueCell ? aqua : amber)
      circle.material.opacity = 0.78 + Math.sin(time * 2.6) * 0.12
    }

    beacons.visible = halos.visible = !frame.snapshot.weather && rescueCell !== undefined
    if (!beacons.visible || !rescueCell) return
    direction.set(...rescueCell.direction)
    normal.copy(direction).multiplyScalar(1 + Math.max(rescueCell.height, frame.seaLevel))
    const distance = MathUtils.smoothstep(camera.position.distanceTo(normal), 0.4, 1.3)
    const flameSize = MathUtils.lerp(0.63, 1, distance)
    const haloSize = MathUtils.lerp(0.021, 0.045, distance)
    halos.material.uniforms.uGain.value = MathUtils.lerp(0.14, 0.82, distance)
    direction.addScaledVector(shoreward, 0.008).normalize()
    for (let i = 0; i < beaconCount; i++) {
      normal.copy(direction).addScaledVector(shoreTangent, (i - 2) * 0.009).normalize()
      const ground = frame.sample?.([normal.x, normal.y, normal.z], rescueCell.id)
      const radius = 1 + Math.max(ground?.height ?? rescueCell.height, frame.seaLevel)
      object.position.copy(normal).multiplyScalar(radius + 0.0015)
      object.quaternion.setFromUnitVectors(north, normal)
      const pulse = 0.86 + Math.sin(time * 11 + i * 2) * 0.14
      object.scale.set(0.009, pulse * 0.019, 0.009).multiplyScalar(flameSize)
      object.updateMatrix()
      beacons.setMatrixAt(i, object.matrix)

      object.position.addScaledVector(normal, 0.008 * flameSize)
      object.quaternion.copy(camera.quaternion)
      object.scale.setScalar(haloSize * pulse)
      object.updateMatrix()
      halos.setMatrixAt(i, object.matrix)
    }
    beacons.instanceMatrix.needsUpdate = true
    halos.instanceMatrix.needsUpdate = true
  })

  return (
    <>
      <mesh ref={ring} name="event-highlight" visible={false}>
        <ringGeometry args={[0.022, 0.025, 48]} />
        <meshBasicMaterial side={DoubleSide} transparent depthWrite={false} toneMapped={false} />
      </mesh>
      <instancedMesh ref={fires} name="rescue-beacons" args={[undefined, undefined, beaconCount]} visible={false} frustumCulled={false}>
        <ModelGeometry model={flame} />
        <meshBasicMaterial vertexColors color="#fff4cd" toneMapped={false} />
      </instancedMesh>
      <instancedMesh ref={glow} args={[undefined, undefined, beaconCount]} visible={false} frustumCulled={false} renderOrder={4}>
        <planeGeometry />
        <shaderMaterial uniforms={haloUniforms} vertexShader={glowVertex} fragmentShader={glowFragment}
          transparent depthWrite={false} blending={AdditiveBlending} />
      </instancedMesh>
    </>
  )
}

export function Routes({ frame, light }: { frame: ScenePlayback; light: SceneLight }) {
  return (
    <>
      <Trail frame={frame} />
      <Travellers frame={frame} light={light} />
      <EventLights frame={frame} light={light} />
    </>
  )
}
