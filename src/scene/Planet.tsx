import { useFrame } from '@react-three/fiber'
import { useCallback, useMemo, useRef, useState } from 'react'
import { DirectionalLight, DoubleSide, Mesh, Vector2, Vector3 } from 'three'
import type { BufferGeometry, MeshStandardMaterial, ShaderMaterial } from 'three'
import type { WorldMap } from '../world/types'
import { Atmosphere } from './Atmosphere'
import type { SceneLight } from './Atmosphere'
import { Camps } from './Camps'
import { prepareInhabitants } from './inhabitants'
import type { Flora } from './inhabitants'
import { sculptPlant } from './models'
import { ContactShadows, Scenery } from './Scenery'
import { SceneGeometry } from './SceneGeometry'
import { clearLandingTrees, type ScenePlayback } from './playback'
import { Routes } from './Routes'
import type { Terrain } from './terrain'
import { textureTerrain } from './terrainMaterial'
import { oceanFragment, oceanVertex } from './weatherShaders'

const families: readonly Flora[] = ['forest', 'acacia', 'pine', 'palm', 'outcrop', 'scrub']
const plants = families.map(family => sculptPlant(family))

export function Planet({ world, terrain, frame }: { world: WorldMap; terrain: Terrain; frame: ScenePlayback }) {
  const life = useMemo(() => prepareInhabitants(world, terrain), [world, terrain])
  const [rescueCell, setRescueCell] = useState(frame.rescueCell)
  const { groves, shadows } = useMemo(() => {
    const groves = {
      ...life.plants,
      forest: clearLandingTrees(life.plants.forest, rescueCell),
      acacia: clearLandingTrees(life.plants.acacia, rescueCell),
      pine: clearLandingTrees(life.plants.pine, rescueCell),
      palm: clearLandingTrees(life.plants.palm, rescueCell),
    }
    const shadows = [groves.forest, groves.acacia, groves.pine, groves.palm, life.camps.flatMap(camp => camp.shelters)]
    return { groves, shadows }
  }, [life, rescueCell])
  const light = useMemo<SceneLight>(() => ({
    uClock: { value: new Vector2() },
    uSun: { value: new Vector3(-0.74, 0.61, 0.42).normalize() },
  }), [])
  const sun = useRef<DirectionalLight>(null)
  const ocean = useRef<Mesh<BufferGeometry, ShaderMaterial>>(null)
  const water = useMemo(() => ({
    ...light, uTide: { value: frame.seaLevel - world.seaLevel },
  }), [light, frame, world])
  const groundMaterial = useCallback<MeshStandardMaterial['onBeforeCompile']>(
    shader => textureTerrain(shader, water.uTide, world.seaLevel), [water, world.seaLevel],
  )
  useFrame((_, delta) => {
    if (rescueCell !== frame.rescueCell) setRescueCell(frame.rescueCell)
    water.uTide.value = frame.seaLevel - world.seaLevel
    if (ocean.current) {
      ocean.current.scale.setScalar((1 + frame.seaLevel) / (1 + world.seaLevel))
      ocean.current.material.uniforms.uTide.value = water.uTide.value
    }
    if (frame.reducedMotion) return
    const time = light.uClock.value.x += Math.min(delta, 0.05)
    const direction = light.uSun.value
    direction.set(-0.74 + Math.sin(time * 0.075) * 0.19,
      0.61 + Math.sin(time * 0.053) * 0.12, 0.42 + Math.sin(time * 0.039) * 0.18).normalize()
    if (sun.current) {
      sun.current.position.copy(direction).multiplyScalar(5)
      sun.current.intensity = 2.48 + Math.sin(time * 0.063) * 0.28
    }
  }, -1)

  if (!terrain.indices.length) return null
  return (
    <group>
      <hemisphereLight args={['#bedffd', '#85704f', 1.45]} />
      <ambientLight color="#9abac9" intensity={0.32} />
      <directionalLight ref={sun} position={[-3.7, 3.05, 2.1]} color="#ffd8a4" intensity={2.48} />
      <directionalLight position={[2.1, 0.8, -4.4]} color="#8dbdff" intensity={0.85} />
      <mesh name="terrain">
        <SceneGeometry position={terrain.positions} color={terrain.colors} normal={terrain.normals} index={terrain.indices} />
        <meshStandardMaterial vertexColors roughness={0.9} onBeforeCompile={groundMaterial} />
      </mesh>
      {terrain.waterIndices.length > 0 && (
        <mesh ref={ocean} name="ocean">
          <SceneGeometry position={terrain.waterPositions} depth={terrain.waterDepth} index={terrain.waterIndices} />
          <shaderMaterial uniforms={water} vertexShader={oceanVertex} fragmentShader={oceanFragment} />
        </mesh>
      )}
      {life.rivers.positions.length > 0 && (
        <mesh>
          <SceneGeometry position={life.rivers.positions} color={life.rivers.colors} />
          <meshBasicMaterial vertexColors side={DoubleSide} />
        </mesh>
      )}
      {families.map((family, index) => (
        <Scenery key={family} model={plants[index]} items={groves[family]} wind={family === 'outcrop' ? undefined : light} />
      ))}
      <ContactShadows groups={shadows} />
      <Camps camps={life.camps} herd={life.herd} light={light} />
      <Routes frame={frame} light={light} />
      <Atmosphere seed={world.seed} radius={1 + world.seaLevel} rain={life.rain} light={light} />
    </group>
  )
}
