import { addAfterEffect, useThree } from '@react-three/fiber'
import { useLayoutEffect } from 'react'
import {
  DataTexture, Frustum, InstancedMesh, LineSegments, MathUtils, Matrix4, Mesh, Ray, ShaderMaterial, Sphere, Vector3,
  type BufferGeometry, type Camera, type Scene,
} from 'three'
import type { Audible, SceneListener } from '../audio/types'
import { buildTerrainOcclusion } from '../ui/terrainOcclusion'
import type { ScenePlayback } from './playback'
import { precipitationVertex } from './weatherShaders'

const instanceSounds = new Map<string, Audible['kind']>([
  ['camp-flames', 'fire'],
  ['settlement-flame', 'fire'],
  ['rescue-beacons', 'fire'],
  ['city-car-traffic', 'car'],
  ['city-wagon-traffic', 'cart'],
  ['city-sail-traffic', 'boat'],
  ['city-ship-traffic', 'boat'],
  ['city-ferry-traffic', 'boat'],
  ['rescue-boats', 'boat'],
  ['migration-canoes', 'boat'],
  ['settlement-shelter', 'village'],
  ['settlement-roof', 'village'],
])

const fullGainDistance = 0.30
const silentDistance = 0.95
const depthBand = 0.004

// Index only vertices used by the ocean mesh. The shader changes their depth with the tide.
function indexShallows(geometry: BufferGeometry) {
  const depths = geometry.getAttribute('oceanDepth')
  const indices = geometry.getIndex()
  const bands = new Map<number, number[]>()
  if (!depths || !indices) return bands
  const visited = new Uint8Array(depths.count)
  for (let i = 0; i < indices.count; i++) {
    const vertex = indices.getX(i)
    if (visited[vertex]) continue
    visited[vertex] = 1
    const band = Math.floor(depths.getX(vertex) / depthBand)
    const existing = bands.get(band)
    if (existing) existing.push(vertex)
    else bands.set(band, [vertex])
  }
  return bands
}

function rainStrength(texture: DataTexture, normal: Vector3) {
  const { data, width, height } = texture.image
  if (!(data instanceof Uint8Array) || width === 0 || height === 0) return 0
  const x = (Math.atan2(normal.z, normal.x) / (2 * Math.PI) + 0.5) * width - 0.5
  const y = MathUtils.clamp((Math.asin(normal.y) / Math.PI + 0.5) * height - 0.5, 0, height - 1)
  const left = Math.floor(x), bottom = Math.floor(y)
  const u = x - left, v = y - bottom
  // The atlas wraps in longitude and uses linear texture filtering.
  const west = MathUtils.euclideanModulo(left, width), east = (west + 1) % width
  const lower = bottom * width, upper = Math.min(bottom + 1, height - 1) * width
  const channel = (index: number) => MathUtils.lerp(
    MathUtils.lerp(data[(lower + west) * 4 + index], data[(lower + east) * 4 + index], u),
    MathUtils.lerp(data[(upper + west) * 4 + index], data[(upper + east) * 4 + index], u), v) / 255
  return MathUtils.smoothstep(channel(0), 0.42, 0.91) * MathUtils.smoothstep(channel(2), 0.47, 0.53) * channel(3)
}

export function createSceneAudioSampler() {
  const origin = new Vector3(), point = new Vector3(), screen = new Vector3()
  const localOrigin = new Vector3(), localPoint = new Vector3()
  const normal = new Vector3(), hit = new Vector3()
  const instance = new Matrix4(), projection = new Matrix4(), terrainInverse = new Matrix4()
  const frustum = new Frustum(), ray = new Ray(), water = new Sphere()
  let oceanGeometry: BufferGeometry | undefined
  let shallows: ReturnType<typeof indexShallows> | undefined

  // The camera and object matrices are from the completed render.
  return (scene: Scene, camera: Camera, seaLevel: number): Audible[] => {
    const terrain = scene.getObjectByName('terrain')
    if (!(terrain instanceof Mesh)) return []
    const ground: BufferGeometry = terrain.geometry
    origin.setFromMatrixPosition(camera.matrixWorld)
    const ocean = scene.getObjectByName('ocean')
    const seaRadius = 1 + seaLevel
    const globe = ground.boundingSphere
    // Include the height of the weather effects above terrain and sea.
    if (globe && origin.distanceTo(point.copy(globe.center).applyMatrix4(terrain.matrixWorld))
      > Math.max(globe.radius, seaRadius) + 0.15 + silentDistance) return []
    water.radius = seaRadius - 0.00006
    terrainInverse.copy(terrain.matrixWorld).invert()
    localOrigin.copy(origin).applyMatrix4(terrainInverse)
    frustum.setFromProjectionMatrix(projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
      camera.coordinateSystem, camera.reversedDepth)

    const sources: Audible[] = []
    const ambient: Partial<Record<'shore' | 'village' | 'rain', { sound: Audible; distance: number }>> = {}
    let blocksTerrain: ReturnType<typeof buildTerrainOcclusion> | undefined

    function add(kind: Audible['kind'], position: Vector3) {
      const distance = origin.distanceTo(position)
      const gain = 1 - MathUtils.smoothstep(distance, fullGainDistance, silentDistance)
      if (gain <= 0 || !frustum.containsPoint(position) || position.lengthSq() < water.radius ** 2) return
      const area = kind === 'shore' || kind === 'village' || kind === 'rain' ? kind : undefined
      if (area && distance >= (ambient[area]?.distance ?? Infinity)) return
      ray.direction.subVectors(position, origin).normalize()
      ray.origin.copy(origin)
      if (ray.intersectSphere(water, hit) && hit.distanceToSquared(origin) < distance ** 2) return
      if (blocksTerrain === undefined) blocksTerrain = buildTerrainOcclusion(ground)
      if (blocksTerrain?.(localOrigin, localPoint.copy(position).applyMatrix4(terrainInverse))) return

      screen.copy(position).applyMatrix4(projection)
      const sound = { kind, gain, pan: MathUtils.clamp(screen.x, -1, 1) }
      if (area) ambient[area] = { sound, distance }
      else sources.push(sound)
    }

    scene.traverseVisible(object => {
      if (!object.layers.test(camera.layers)) return
      if (object instanceof InstancedMesh && !Array.isArray(object.material) && object.material.visible) {
        const kind = instanceSounds.get(object.name)
        if (!kind) return
        for (let i = 0; i < object.count; i++) {
          object.getMatrixAt(i, instance)
          // Camp flame matrices are planted at ground level. Sample inside the visible flame.
          point.set(0, kind === 'fire' ? 0.35 : 0, 0).applyMatrix4(instance).applyMatrix4(object.matrixWorld)
          add(kind, point)
        }
      } else if (object instanceof LineSegments && object.material instanceof ShaderMaterial && object.material.visible) {
        const phases = object.geometry.getAttribute('aPhase')
        const clock = object.material.uniforms.uClock?.value
        if (!phases || !clock) return
        const weather = object.material.vertexShader === precipitationVertex
        if (!weather && !object.material.uniforms.uSun) return
        const climate = object.material.uniforms.uClimate?.value
        const positions = object.geometry.getAttribute('position')
        // Both precipitation renderers emit pairs of vertices per rain streak.
        // Sparse samples suffice for the position of the surrounding shower.
        for (let i = 0; i < positions.count; i += 24) {
          point.fromBufferAttribute(positions, i)
          normal.copy(point).normalize()
          if (weather && (!(climate instanceof DataTexture) || rainStrength(climate, normal) < 0.015)) continue
          const progress = MathUtils.euclideanModulo(phases.getX(i) + clock.x * (weather ? 2.45 : 2.3), 1)
          if (progress === 0) continue
          const height = weather ? Math.max(point.length(), seaRadius) + (1 - progress) * 0.095 + 0.004
            : point.length() + 0.092 - progress * 0.085
          point.copy(normal).multiplyScalar(height)
          point.x -= progress * (weather ? 0.025 : 0.027)
          point.z += progress * (weather ? 0.015 : 0.014)
          add('rain', point.applyMatrix4(object.matrixWorld))
        }
      }
    })

    if (ocean instanceof Mesh && ocean.visible && ocean.material instanceof ShaderMaterial && ocean.material.visible) {
      const surface: BufferGeometry = ocean.geometry
      if (surface !== oceanGeometry) {
        oceanGeometry = surface
        shallows = indexShallows(surface)
      }
      const tide = ocean.material.uniforms.uTide.value as number
      const depths = surface.getAttribute('oceanDepth')
      const positions = surface.getAttribute('position')
      const firstBand = Math.floor(-tide / depthBand)
      const lastBand = Math.floor((depthBand - tide) / depthBand)
      for (let band = firstBand; band <= lastBand; band++) {
        for (const i of shallows?.get(band) ?? []) {
          const depth = depths.getX(i) + tide
          if (depth < 0.0004 || depth > depthBand) continue
          add('shore', point.fromBufferAttribute(positions, i).applyMatrix4(ocean.matrixWorld))
        }
      }
    }

    for (const { sound } of Object.values(ambient)) sources.push(sound)
    return sources
  }
}

export function SceneAudio({ frame, listener }: { frame: ScenePlayback; listener: SceneListener }) {
  const get = useThree(state => state.get)
  useLayoutEffect(() => {
    const sample = createSceneAudioSampler()
    let nextSample = -Infinity
    let hadSources = false
    // Sample after instance updates, including fleets mounted by a new archive layout.
    const unsubscribe = addAfterEffect(time => {
      if (!listener.active) {
        nextSample = -Infinity
        hadSources = false
        return
      }
      if (time < nextSample) return
      nextSample = time + 100
      const { scene, camera, gl } = get()
      const sources = gl.getContext().isContextLost() ? [] : sample(scene, camera, frame.seaLevel)
      listener.mix(sources)
      hadSources = sources.length > 0
    })
    return () => {
      unsubscribe()
      if (hadSources && listener.active) listener.mix([])
    }
  }, [frame, get, listener])
  return null
}
