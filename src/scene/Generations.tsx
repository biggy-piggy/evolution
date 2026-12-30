import { useFrame } from '@react-three/fiber'
import { useLayoutEffect, useMemo, useRef } from 'react'
import { Color, DynamicDrawUsage, Frustum, MathUtils, Matrix4, Object3D, Sphere, Vector3, type InstancedMesh } from 'three'
import type { Community } from '../sim/protocol'
import { tribes } from '../world/types'
import type { SceneLight } from './Atmosphere'
import { tangent } from './cityGeometry'
import { grazingCattle } from './cityModels'
import { cityEra, type CitySite, type Stroll } from './citySites'
import { sculptCanoe, sculptWalker } from './models'
import { landingSurface, type ScenePlayback } from './playback'
import { ModelGeometry } from './Scenery'

const mammoth = sculptWalker(true)
const canoe = sculptCanoe()
const maxPeople = Object.keys(tribes).length * 7
const skin = new Color('#a77051')
const hair = new Color('#392a27')
const hide = new Color('#6d4c37')
const linen = new Color('#d1b686')
const indigo = new Color('#354857')
const ivory = new Color('#e9d8b8')
const wood = new Color('#774c2b')
const russet = new Color('#a26b4a')
const workwear = new Color('#628697')
const animalWhite = new Color('#d7ba99')
const animalDark = new Color('#866653')
const clan = Object.fromEntries(Object.entries(tribes).map(([id, tribe]) => [id, new Color(tribe.color)]))

function walkRoute(path: Stroll, time: number, position: Vector3, aim: Vector3) {
  const step = ((time * path.speed + path.phase) % 1) * path.path.length
  const i = Math.floor(step)
  aim.copy(path.path[(i + 1) % path.path.length])
  position.copy(path.path[i]).lerp(aim, step - i)
}

export function inhabitantStyle(group: Community, tick: number) {
  const era = cityEra(tick)
  const adaptation = MathUtils.clamp(group.society?.adaptation ?? 0, 0, 1)
  const upright = MathUtils.clamp(era * 0.20 + adaptation * 0.5, 0, 1)
  const skills = group.society?.skills
  const coat = era === 1 && skills?.includes('shelter')
  return {
    era, upright, coat, staff: era === 2 && skills?.includes('tools'),
    overalls: era === 5 && (skills?.includes('engineering') || skills?.includes('transport')),
    cadence: 7.5 + upright * 4.2,
    swing: 0.62 - upright * 0.24,
  }
}

interface Props {
  frame: ScenePlayback
  sites: readonly CitySite[]
  light: SceneLight
}

export function Inhabitants({ frame, sites, light }: Props) {
  const bodies = useRef<InstancedMesh>(null)
  const heads = useRef<InstancedMesh>(null)
  const details = useRef<InstancedMesh>(null)
  const wildlife = useRef<InstancedMesh>(null)
  const livestock = useRef<InstancedMesh>(null)
  const boats = useRef<InstancedMesh>(null)
  const scratch = useMemo(() => ({
    actor: new Object3D(), part: new Object3D(), worldPart: new Object3D(), aim: new Vector3(),
    front: new Vector3(), side: new Vector3(), normal: new Vector3(), near: new Vector3(), tint: new Color(),
    visible: new Frustum(), projection: new Matrix4(), bounds: new Sphere(new Vector3(), 0.11),
  }), [])

  useLayoutEffect(() => {
    for (const ref of [bodies, heads, details, wildlife, livestock, boats]) {
      ref.current?.instanceMatrix.setUsage(DynamicDrawUsage)
    }
  }, [])

  useFrame(({ camera }) => {
    const bodyBatch = bodies.current, headBatch = heads.current, detailBatch = details.current
    const wildBatch = wildlife.current, cattleBatch = livestock.current, boatBatch = boats.current
    if (!bodyBatch || !headBatch || !detailBatch || !wildBatch || !cattleBatch || !boatBatch) return
    const { actor, part, worldPart, aim, front, side, normal, near, tint, visible, projection, bounds } = scratch
    visible.setFromProjectionMatrix(projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
    const { tick, communities } = frame.snapshot
    const time = light.uClock.value.x
    let bodyIndex = 0, headIndex = 0, detailIndex = 0, wildIndex = 0, cattleIndex = 0, boatIndex = 0

    for (const [index, group] of communities.entries()) {
      if (group.population <= 0 || group.society?.mergedInto) continue
      const pose = frame.poses.get(group.tribeId)
      if (!pose) continue
      bounds.center.copy(pose.position)
      if (!visible.intersectsSphere(bounds)) continue
      const site = sites.find(item => item.tribe === group.tribeId)
      const close = camera.position.distanceToSquared(pose.position) < 1.65 ** 2

      // Walking and embarked figures share the same interpolated position from playback.
      if (group.boats) {
        const shared = communities.some((other, i) => i < index && other.boats && other.population > 0
          && !other.society?.mergedInto && other.cellId === group.cellId && other.nextCellId === group.nextCellId
          && other.progress === group.progress)
        if (!shared) {
          facing(pose.direction, pose.forward)
          for (let i = 0; i < (close ? 2 : 1); i++) {
            const wave = frame.reducedMotion ? 0 : Math.sin(time * 3.4 + i * 1.9)
            actor.position.copy(pose.direction).addScaledVector(side, i * 0.011).addScaledVector(front, -i * 0.012)
              .normalize().multiplyScalar(pose.position.length() + 0.0015 + wave * 0.00055)
            aim.copy(actor.position).add(front)
            orient()
            actor.rotateZ(wave * 0.09)
            actor.scale.setScalar(0.0125)
            actor.updateMatrix()
            boatBatch.setMatrixAt(boatIndex++, actor.matrix)
          }
        }
      } else if (close) {
        const groupOnTrail = group.nextCellId !== null || group.cellId !== group.society?.home
        const local = groupOnTrail ? undefined : site?.residents
        const style = inhabitantStyle(group, tick)
        const colors = [hide, style.coat ? russet : hide, russet, linen, indigo, workwear]
        const jacket = colors[style.era]
        const scaleByEra = style.era === 5 ? 1.18 : 1

        if (local?.length) {
          for (const [i, resident] of local.entries()) {
            walkRoute(resident, frame.reducedMotion ? 0 : time, actor.position, aim)
            if (actor.position.length() <= 1 + frame.seaLevel) continue
            orient()
            person(i, resident.size * scaleByEra, !frame.reducedMotion)
          }
        } else {
          facing(pose.direction, pose.forward)
          const feet = frame.world.cells[group.cellId]
          const next = group.nextCellId === null ? undefined : frame.world.cells[group.nextCellId]
          const count = groupOnTrail ? 5 : 3
          for (let i = 0; i < count; i++) {
            near.copy(pose.direction).addScaledVector(side, (i % 2 === 0 ? 1 : -1) * Math.ceil(i / 2) * 0.0028)
              .addScaledVector(front, -i * 0.0040).normalize()
            const ground = feet && (landingSurface(frame, near, feet) ?? (next && landingSurface(frame, near, next)))
            if (ground && ground.height <= frame.seaLevel) continue
            actor.position.copy(near).multiplyScalar(ground ? 1 + ground.height : pose.position.length())
            aim.copy(actor.position).add(front)
            orient()
            person(i, (0.011 - i * 0.00035) * scaleByEra, !frame.reducedMotion && group.nextCellId !== null)
          }
        }

        function person(i: number, size: number, walking: boolean) {
          const stride = walking ? Math.sin(time * style.cadence + i * 2.13) : 0
          const lift = Math.abs(stride) * size * (0.058 - style.upright * 0.019)
          actor.position.addScaledVector(actor.up, 0.0007 + lift)
          actor.rotateZ(stride * (0.10 - style.upright * 0.058))
          actor.scale.setScalar(size)
          actor.updateMatrix()
          const lean = (1 - style.upright) * 0.18
          const hips = 0.43 + style.upright * 0.085
          const shoulder = 0.78 + style.upright * 0.13
          tint.copy(jacket).lerp(clan[group.tribeId], style.era > 1 ? 0.24 : 0.09)
          const breadth = 0.34 - style.upright * 0.037
          limb(bodyBatch!, bodyIndex++, 0, (shoulder + hips) / 2, lean * 0.49,
            breadth, shoulder - hips + 0.07, 0.25, tint, lean * 2.1)
          limb(headBatch!, headIndex++, 0, shoulder + 0.108, lean, 0.245, 0.266, 0.227, skin)
          limb(headBatch!, headIndex++, 0, shoulder + 0.181, lean - 0.033,
            0.265 - style.upright * 0.026, style.coat ? 0.23 : 0.143, 0.25, style.coat ? hide : hair)
          if (style.era >= 3 || style.coat) {
            limb(bodyBatch!, bodyIndex++, 0, hips + 0.012, 0.012, 0.36, style.era === 4 ? 0.31 : 0.17, 0.28, tint)
            limb(detailBatch!, detailIndex++, 0, hips + 0.07, 0.145, 0.28, 0.044, 0.031, clan[group.tribeId])
          }
          if (style.staff) limb(detailBatch!, detailIndex++, 0.245, 0.43, 0.18, 0.025, 0.82, 0.025, wood, -0.21 + stride * 0.28)
          if (style.overalls) {
            limb(headBatch!, headIndex++, 0, shoulder + 0.211, lean, 0.275, 0.125, 0.268, ivory)
            limb(detailBatch!, detailIndex++, 0, shoulder - 0.06, 0.147, 0.21, 0.043, 0.024, ivory)
            limb(detailBatch!, detailIndex++, 0, shoulder - 0.06, -0.135, 0.21, 0.043, 0.024, ivory)
          }
          for (const sign of [-1, 1]) {
            const step = stride * sign * style.swing
            limb(bodyBatch!, bodyIndex++, sign * 0.093, hips * 0.51, Math.sin(step) * hips * 0.39,
              0.129, hips + 0.016, 0.112, style.era >= 4 ? indigo : hide, -step)
            const arm = (shoulder - hips) * (1.29 - style.upright * 0.17)
            limb(bodyBatch!, bodyIndex++, sign * (breadth * 0.54 + 0.014), shoulder - arm * 0.43,
              lean + Math.sin(-step) * arm * 0.33, 0.103, arm, 0.100, style.era < 1 ? skin : tint, step)
          }
        }
      }
    }

    for (const site of sites) {
      for (const animal of site.animals) {
        if (camera.position.distanceToSquared(animal.path[0]) > 1.85 ** 2) continue
        bounds.center.copy(animal.path[0])
        if (!visible.intersectsSphere(bounds)) continue
        walkRoute(animal, frame.reducedMotion ? 0 : time * 0.74, actor.position, aim)
        if (actor.position.length() <= 1 + frame.seaLevel) continue
        orient()
        actor.rotateZ(frame.reducedMotion ? 0 : Math.sin(time * 7 + animal.phase * 17) * 0.051)
        actor.scale.setScalar(site.wild ? animal.size * 1.24 : animal.size * 0.78)
        actor.updateMatrix()
        if (site.wild) wildBatch.setMatrixAt(wildIndex++, actor.matrix)
        else {
          paint(cattleBatch, cattleIndex, animal.phase > 0.47 ? animalWhite : animalDark)
          cattleBatch.setMatrixAt(cattleIndex++, actor.matrix)
        }
      }
    }

    commit(bodyBatch, bodyIndex)
    commit(headBatch, headIndex)
    commit(detailBatch, detailIndex)
    commit(wildBatch, wildIndex)
    commit(cattleBatch, cattleIndex)
    commit(boatBatch, boatIndex)

    function facing(radial: Vector3, forward: Vector3) {
      front.copy(forward).projectOnPlane(radial)
      if (front.lengthSq() < 1e-8) tangent(radial, front)
      front.normalize()
      side.crossVectors(radial, front).normalize()
    }

    function orient() {
      actor.up.copy(actor.position).normalize()
      normal.subVectors(aim, actor.position).projectOnPlane(actor.up)
      if (normal.lengthSq() < 1e-10) tangent(actor.up, normal)
      actor.lookAt(aim.copy(actor.position).add(normal))
    }

    function limb(mesh: InstancedMesh, index: number, x: number, y: number, z: number,
      width: number, height: number, depth: number, color: Color, pitch = 0) {
      part.position.set(x, y, z)
      part.scale.set(width, height, depth)
      part.rotation.set(pitch, 0, 0)
      part.updateMatrix()
      worldPart.matrix.multiplyMatrices(actor.matrix, part.matrix)
      mesh.setMatrixAt(index, worldPart.matrix)
      paint(mesh, index, color)
    }
  })

  return (
    <>
      <instancedMesh ref={bodies} name="age-people" args={[undefined, undefined, maxPeople * 6]} count={0} frustumCulled={false}>
        <cylinderGeometry args={[0.44, 0.5, 1, 6]} />
        <meshStandardMaterial roughness={0.88} emissive="#766451" emissiveIntensity={0.28} />
      </instancedMesh>
      <instancedMesh ref={heads} args={[undefined, undefined, maxPeople * 3]} count={0} frustumCulled={false}>
        <icosahedronGeometry args={[0.5, 0]} />
        <meshStandardMaterial roughness={0.88} emissive="#766451" emissiveIntensity={0.28} />
      </instancedMesh>
      <instancedMesh ref={details} args={[undefined, undefined, maxPeople * 3]} count={0} frustumCulled={false}>
        <boxGeometry />
        <meshStandardMaterial roughness={0.85} />
      </instancedMesh>
      <instancedMesh ref={wildlife} name="early-wildlife" args={[undefined, undefined, maxPeople]} count={0} frustumCulled={false}>
        <ModelGeometry model={mammoth} />
        <meshStandardMaterial vertexColors roughness={0.82} />
      </instancedMesh>
      <instancedMesh ref={livestock} name="pasture-herds" args={[undefined, undefined, maxPeople]} count={0} frustumCulled={false}>
        <ModelGeometry model={grazingCattle} />
        <meshStandardMaterial vertexColors roughness={0.88} />
      </instancedMesh>
      <instancedMesh ref={boats} name="migration-canoes" args={[undefined, undefined, maxPeople]} count={0} frustumCulled={false}>
        <ModelGeometry model={canoe} />
        <meshStandardMaterial vertexColors roughness={0.78} />
      </instancedMesh>
    </>
  )
}

function commit(mesh: InstancedMesh, count: number) {
  mesh.count = count
  if (!count) return
  mesh.instanceMatrix.clearUpdateRanges()
  mesh.instanceMatrix.addUpdateRange(0, count * 16)
  mesh.instanceMatrix.needsUpdate = true
}

function paint(mesh: InstancedMesh, index: number, color: Color) {
  const values = mesh.instanceColor?.array
  const offset = index * 3
  if (values && values[offset] === Math.fround(color.r) && values[offset + 1] === Math.fround(color.g)
    && values[offset + 2] === Math.fround(color.b)) return
  mesh.setColorAt(index, color)
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
}
