import { useFrame } from '@react-three/fiber'
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AmbientLight, Color, DirectionalLight, DoubleSide, HemisphereLight, Mesh, Vector2, Vector3, Vector4 } from 'three'
import type { BufferGeometry, MeshStandardMaterial, ShaderMaterial } from 'three'
import type { Snapshot } from '../sim/protocol'
import type { WorldMap } from '../world/types'
import { Atmosphere } from './Atmosphere'
import type { SceneLight } from './Atmosphere'
import { Camps } from './Camps'
import { prepareInhabitants } from './inhabitants'
import type { Flora } from './inhabitants'
import { sculptPlant } from './models'
import { ContactShadows, Scenery } from './Scenery'
import { Consequences } from './Consequences'
import { SceneGeometry } from './SceneGeometry'
import { clearLandingTrees, type ScenePlayback } from './playback'
import { Routes } from './Routes'
import { Settlements } from './Settlements'
import {
  clearSettlementPlants, eveningLightSlots, eveningSources, hasElectricity, makeClimateAtlas,
  sameCells, sameClearings, settlementClearings, stormCenters,
} from './planetWeather'
import { WeatherPrecipitation } from './WeatherPrecipitation'
import { makeWeatherRivers } from './weatherRivers'
import type { Terrain } from './terrain'
import { textureTerrain } from './terrainMaterial'
import { oceanFragment, oceanVertex, riverFragment, riverVertex } from './weatherShaders'

const families: readonly Flora[] = ['forest', 'acacia', 'pine', 'palm', 'outcrop', 'scrub']
const plants = families.map(family => sculptPlant(family))

const sunDay = new Color('#ffd8a4')
const sunDusk = new Color('#ffbc8f')
const skyDay = new Color('#bedffd')
const skyDusk = new Color('#82a8ec')
const groundDay = new Color('#85704f')
const groundDusk = new Color('#4e5e88')
const ambientDay = new Color('#9abac9')
const ambientDusk = new Color('#8aa8e0')
const sunset = new Vector3(-0.92, 0.37, 0.09).normalize()
const climateProgram = () => 'terrain-with-climate'
const demoProgram = () => 'terrain-with-tide'

function readWeatherFeatures(world: WorldMap, snapshot: Snapshot) {
  const { weather } = snapshot
  return {
    active: weather !== undefined,
    centers: weather?.regions.map(region => region.cellId) ?? [],
    rivers: weather?.rivers ?? [],
    outlets: weather?.outlets,
    clearings: weather ? settlementClearings(world, snapshot) : [],
  }
}

export function Planet({ world, terrain, frame }: { world: WorldMap; terrain: Terrain; frame: ScenePlayback }) {
  const life = useMemo(() => prepareInhabitants(world, terrain), [world, terrain])
  const [rescueCell, setRescueCell] = useState(frame.rescueCell)
  const [features, setFeatures] = useState(() => readWeatherFeatures(world, frame.snapshot))
  const { active, centers, rivers, outlets, clearings } = features
  const { groves, shadows } = useMemo(() => {
    const groves = { ...life.plants }
    for (const family of families) {
      if (family === 'outcrop') continue
      const items = life.plants[family]
      groves[family] = active ? clearSettlementPlants(items, clearings)
        : family === 'scrub' ? items : clearLandingTrees(items, rescueCell)
    }
    const shadows = [groves.forest, groves.acacia, groves.pine, groves.palm]
    if (!active) shadows.push(life.camps.flatMap(camp => camp.shelters))
    return { groves, shadows }
  }, [life, rescueCell, active, clearings])
  const buildRivers = useMemo(() => makeWeatherRivers(world, terrain), [world, terrain])
  const stormCells = useMemo(() => stormCenters(world, centers), [world, centers])
  const riverMesh = useMemo(() => active ? buildRivers(rivers, outlets) : life.rivers, [active, buildRivers, rivers, outlets, life.rivers])

  const light = useMemo<SceneLight>(() => ({
    uClock: { value: new Vector2(0, frame.snapshot.weather && hasElectricity(frame.snapshot) ? 1 : 0) },
    uSun: { value: new Vector3(-0.74, 0.61, 0.42).normalize() },
  }), [frame])
  const sun = useRef<DirectionalLight>(null)
  const sky = useRef<HemisphereLight>(null)
  const ambient = useRef<AmbientLight>(null)
  const rim = useRef<DirectionalLight>(null)
  const ocean = useRef<Mesh<BufferGeometry, ShaderMaterial>>(null)
  const atlas = useMemo(() => makeClimateAtlas(world), [world])
  useLayoutEffect(() => () => atlas.texture.dispose(), [atlas])
  const cityLights = useMemo(() => ({ value: Array.from({ length: eveningLightSlots }, () => new Vector4()) }), [])
  const weather = useMemo(() => ({
    uClimate: { value: atlas.texture },
    uIce: { value: 0 },
    uClock: light.uClock,
    uSun: light.uSun,
    uCityLights: cityLights,
  }), [atlas, light, cityLights])
  const water = useMemo(() => ({
    ...light, uTide: { value: frame.seaLevel - world.seaLevel },
    uCityLights: cityLights,
  }), [light, frame, world, cityLights])
  const sea = useMemo(() => ({ value: new Vector2(frame.seaLevel, 0) }), [frame])
  const riverUniforms = useMemo(() => ({ uSea: sea, uClock: light.uClock }), [sea, light])
  const groundMaterial = useCallback<MeshStandardMaterial['onBeforeCompile']>(
    shader => textureTerrain(shader, water.uTide, world.seaLevel, active ? weather : undefined),
    [active, water, weather, world.seaLevel],
  )
  const seen = useRef<{ snapshot: Snapshot; frame: ScenePlayback } | undefined>(undefined)
  const powered = useRef(false)
  useFrame((_, delta) => {
    if (rescueCell !== frame.rescueCell) setRescueCell(frame.rescueCell)
    const snapshot = frame.snapshot
    if (snapshot !== seen.current?.snapshot || frame !== seen.current.frame) {
      const previous = seen.current
      seen.current = { snapshot, frame }
      const next = readWeatherFeatures(world, snapshot)
      const nextCenters = sameCells(centers, next.centers) ? centers : next.centers
      const nextRivers = sameCells(rivers, next.rivers) ? rivers : next.rivers
      const nextOutlets = sameCells(outlets, next.outlets) ? outlets : next.outlets
      const nextClearings = sameClearings(clearings, next.clearings) ? clearings : next.clearings
      if (active !== next.active || nextCenters !== centers || nextRivers !== rivers
        || nextOutlets !== outlets || nextClearings !== clearings) {
        setFeatures({ active: next.active, centers: nextCenters, rivers: nextRivers, outlets: nextOutlets, clearings: nextClearings })
      }
      const climate = snapshot.weather
      if (climate && climate !== previous?.snapshot.weather) {
        atlas.update(climate)
        weather.uIce.value = climate.ice
      }
      powered.current = next.active && hasElectricity(snapshot)
      const sources = powered.current ? eveningSources(world, snapshot, terrain.sample) : []
      for (const [i, light] of cityLights.value.entries()) {
        const source = sources[i]
        if (source) light.set(...source.direction, source.intensity)
        else light.set(0, 0, 0, 0)
      }
    }

    sea.value.x = frame.seaLevel
    water.uTide.value = sea.value.x - world.seaLevel
    if (ocean.current) {
      ocean.current.scale.setScalar((1 + sea.value.x) / (1 + world.seaLevel))
      ocean.current.material.uniforms.uTide.value = water.uTide.value
    }
    const elapsed = Math.min(delta, 0.05)
    const target = powered.current ? 1 : 0
    light.uClock.value.y = frame.reducedMotion ? target
      : light.uClock.value.y + (target - light.uClock.value.y) * (1 - Math.exp(-elapsed / 0.85))
    if (Math.abs(target - light.uClock.value.y) < 0.001) light.uClock.value.y = target
    if (frame.reducedMotion && !active) return
    const time = light.uClock.value.x += frame.reducedMotion ? 0 : elapsed
    const dusk = light.uClock.value.y
    const direction = light.uSun.value
    direction.set(-0.74 + Math.sin(time * 0.075) * 0.19,
      0.61 + Math.sin(time * 0.053) * 0.12, 0.42 + Math.sin(time * 0.039) * 0.18)
      .lerp(sunset, dusk).normalize()
    if (sun.current) {
      sun.current.position.copy(direction).multiplyScalar(5)
      sun.current.color.copy(sunDay).lerp(sunDusk, dusk)
      const dayIntensity = 2.48 + Math.sin(time * 0.063) * 0.28
      sun.current.intensity = dayIntensity + (1.0 - dayIntensity) * dusk
    }
    if (sky.current) {
      sky.current.color.copy(skyDay).lerp(skyDusk, dusk)
      sky.current.groundColor.copy(groundDay).lerp(groundDusk, dusk)
      sky.current.intensity = 1.45 - dusk * 0.94
    }
    if (ambient.current) {
      ambient.current.color.copy(ambientDay).lerp(ambientDusk, dusk)
      ambient.current.intensity = 0.32 - dusk * 0.18
    }
    if (rim.current) rim.current.intensity = 0.85 - dusk * 0.28
  }, -1)

  if (!terrain.indices.length) return null
  return (
    <group>
      <hemisphereLight ref={sky} args={['#bedffd', '#85704f', 1.45]} />
      <ambientLight ref={ambient} color="#9abac9" intensity={0.32} />
      <directionalLight ref={sun} position={[-3.7, 3.05, 2.1]} color="#ffd8a4" intensity={2.48} />
      <directionalLight ref={rim} position={[2.1, 0.8, -4.4]} color="#8dbdff" intensity={0.85} />
      <mesh name="terrain">
        <SceneGeometry position={terrain.positions} color={terrain.colors} normal={terrain.normals} index={terrain.indices} />
        <meshStandardMaterial key={active ? 'climate' : 'demo'} vertexColors roughness={0.9} onBeforeCompile={groundMaterial}
          customProgramCacheKey={active ? climateProgram : demoProgram} />
      </mesh>
      {terrain.waterIndices.length > 0 && (
        <mesh ref={ocean} name="ocean">
          <SceneGeometry position={terrain.waterPositions} depth={terrain.waterDepth} index={terrain.waterIndices} />
          <shaderMaterial uniforms={water} vertexShader={oceanVertex} fragmentShader={oceanFragment} />
        </mesh>
      )}
      {riverMesh.positions.length > 0 && (
        <mesh>
          <SceneGeometry position={riverMesh.positions} color={riverMesh.colors} />
          {active
            ? <shaderMaterial vertexColors side={DoubleSide} uniforms={riverUniforms}
              vertexShader={riverVertex} fragmentShader={riverFragment} />
            : <meshBasicMaterial vertexColors side={DoubleSide} />}
        </mesh>
      )}
      {families.map((family, index) => (
        <Scenery key={family} model={plants[index]} items={groves[family]} wind={family === 'outcrop' ? undefined : light} />
      ))}
      <ContactShadows groups={shadows} />
      {active ? <Settlements frame={frame} terrain={terrain} light={light} />
        : <Camps camps={life.camps} herd={life.herd} light={light} />}
      <Routes frame={frame} light={light} />
      <Consequences frame={frame} terrain={terrain} />
      <Atmosphere seed={world.seed} radius={1 + world.seaLevel} rain={life.rain} light={light}
        climate={active ? weather.uClimate : undefined} />
      {active && <WeatherPrecipitation world={world} terrain={terrain} centers={stormCells} light={light}
        atlas={weather.uClimate} sea={sea} />}
    </group>
  )
}
