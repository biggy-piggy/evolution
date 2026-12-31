import {
  BufferAttribute, BufferGeometry, DataTexture, Group, InstancedMesh, LineSegments, Matrix4, Mesh,
  MeshBasicMaterial, Object3D, PerspectiveCamera, Scene, ShaderMaterial, Vector2, Vector3,
} from 'three'
import { describe, expect, it } from 'vitest'
import { eyra } from '../sim/crossing'
import { advance, newGame, snapshotOf } from '../sim/engine'
import { archiveSnapshot } from '../ui/historyView'
import { trafficPose } from './CityTraffic'
import { buildCityConnections, cityLinks } from './cityConnections'
import { buildCitySites } from './citySites'
import { prepareInhabitants } from './inhabitants'
import { createSceneAudioSampler } from './SceneAudio'
import { setPlacement } from './Scenery'
import { buildTerrain } from './terrain'
import { precipitationVertex } from './weatherShaders'

function terrainMesh(terrain: ReturnType<typeof buildTerrain>) {
  return new BufferGeometry()
    .setAttribute('position', new BufferAttribute(terrain.positions, 3))
    .setIndex(new BufferAttribute(terrain.indices, 1))
}

function setup(terrainGeometry = new BufferGeometry()) {
  const scene = new Scene()
  const terrain = new Mesh(terrainGeometry)
  terrain.name = 'terrain'
  scene.add(terrain)
  const camera = new PerspectiveCamera(36, 1, 0.03, 100)
  camera.position.z = 1.29
  const sample = createSceneAudioSampler()
  function read(sea = 0, aim = new Vector3(0, 0, 1)) {
    camera.lookAt(aim)
    camera.updateMatrixWorld()
    scene.updateMatrixWorld()
    return sample(scene, camera, sea)
  }
  return { scene, camera, read }
}

function place(name: string, ...positions: [number, number, number][]) {
  const batch = new InstancedMesh(new BufferGeometry(), new MeshBasicMaterial(), positions.length)
  batch.name = name
  positions.forEach(([x, y, z], i) => {
    batch.setMatrixAt(i, new Matrix4().makeScale(0.01, 0.01, 0.01).setPosition(x, y, z))
  })
  return batch
}

describe('scene audio', () => {
  it('finds the visible starting flame in the Crossing and keeps an unlit early hearth silent', () => {
    const crossing = eyra(80)
    const terrain = buildTerrain(crossing.map)
    const { fire } = prepareInhabitants(crossing.map, terrain).camps[0]
    const { scene, camera, read } = setup(terrainMesh(terrain))
    const object = new Object3D()
    setPlacement(object, fire)
    const flames = place('camp-flames', object.position.toArray())
    flames.setMatrixAt(0, object.matrix)
    scene.add(flames)
    camera.position.copy(object.position).setLength(object.position.length() + 0.28)
    expect(read(crossing.seaLevel, object.position)).toEqual([
      { kind: 'fire', gain: 1, pan: expect.any(Number) },
    ])

    const start = newGame('eyra')
    const fullGameTerrain = buildTerrain(start.map)
    const { geo } = buildCitySites(start.map, fullGameTerrain.sample, snapshotOf(start))
    expect(geo.parts.get('hearth')?.length).toBeGreaterThan(0)
    expect(geo.parts.has('flame')).toBe(false)
  })

  it('reads transformed flame and traffic instances, preserving multiple sources and screen pan', () => {
    const { scene, read } = setup()
    const layout = new Group()
    layout.position.x = 0.03
    const ferry = place('city-ferry-traffic', [0.01, 0, 1.01], [0.5, 0, 1.01])
    layout.add(ferry)
    ferry.count = 1
    scene.add(layout, place('camp-flames', [-0.05, 0, 1.02]), place('settlement-flame', [-0.03, 0, 1.02]),
      place('settlement-hearth', [0, 0, 1.02]), place('city-wagon-traffic', [0, 0, 1.02]),
      place('city-car-traffic', [0.02, 0, 1.02]), place('migration-canoes', [0, 0, 1.01]))

    const mix = read()
    expect(mix.map(source => source.kind)).toEqual(['boat', 'fire', 'fire', 'cart', 'car', 'boat'])
    expect(mix.every(source => source.gain === 1)).toBe(true)
    expect(mix[0].pan).toBeCloseTo(0.04 / (0.28 * Math.tan(Math.PI / 10)), 4)
    expect(mix[1].pan).toBeLessThan(0)
    ferry.setMatrixAt(0, new Matrix4().makeTranslation(-0.06, 0, 1.01))
    expect(read()[0].pan).toBeLessThan(0)
    layout.visible = false
    expect(read().filter(source => source.kind === 'boat')).toHaveLength(1)
  })

  it('uses only visible rescue beacons and canoes, clips the frame and fades to silence on orbit', () => {
    const { scene, camera, read } = setup()
    const beacon = place('rescue-beacons', [0, 0, 1.02])
    const canoe = place('rescue-boats', [0.16, 0, 1.01])
    beacon.visible = false
    scene.add(beacon, canoe)

    expect(read()).toEqual([])
    beacon.visible = true
    expect(read().map(source => source.kind)).toEqual(['fire'])
    expect(read(0, new Vector3(0.16, 0, 1.01)).map(source => source.kind)).toEqual(['boat'])
    camera.position.z = 1.6
    expect(read()[0].gain).toBeGreaterThan(0)
    expect(read()[0].gain).toBeLessThan(1)
    camera.position.z = 3.8
    expect(read()).toEqual([])
  })

  it('pans with the replacement ferry pose from the world 9 archive', () => {
    const initial = newGame('9')
    const finished = snapshotOf(advance(initial, 18000))
    const archive = archiveSnapshot(finished.history!.find(moment => moment.tick === finished.tick)!, finished.events)
    const terrain = buildTerrain(initial.map)
    const { traffic } = buildCityConnections(initial.map, terrain.sample, cityLinks(archive), archive.seaLevel, archive.seaLevel)
    const lane = traffic.find(item => item.kind === 'ferry')!
    const { scene, camera, read } = setup(terrainMesh(terrain))
    const pose = new Vector3(), forward = new Vector3()
    trafficPose(lane, 0, 0, pose, forward)
    pose.setLength(1 + archive.seaLevel + 0.0016)
    const aim = pose.clone()
    camera.position.copy(aim).setLength(aim.length() + 0.32)
    const batch = place('city-ferry-traffic', pose.toArray())
    scene.add(batch)
    const [before] = read(archive.seaLevel, aim)
    expect(before.kind).toBe('boat')
    expect(before.pan).toBeCloseTo(0)
    trafficPose(lane, 1, 0, pose, forward)
    pose.setLength(1 + archive.seaLevel + 0.0016)
    batch.setMatrixAt(0, new Matrix4().setPosition(pose))
    const [after] = read(archive.seaLevel, aim)
    expect(after.kind).toBe('boat')
    expect(Math.abs(after.pan - before.pan)).toBeGreaterThan(0.01)
  })

  it('drops projected sources behind the horizon, underwater or occluded by terrain', () => {
    const ridge = new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array([
      -0.02, -0.03, 1.15, 0.02, -0.03, 1.15, 0, 0.03, 1.15,
    ]), 3))
    const { scene, read } = setup(ridge)
    scene.add(place('city-car-traffic', [0, 0, 1.02]), place('settlement-flame', [0.05, 0, 1.012]),
      place('city-ferry-traffic', [0.70, 0, 0.715]))

    expect(read().map(source => source.kind)).toEqual(['fire'])
    expect(read(0.03)).toEqual([])
    const positions = ridge.getAttribute('position')
    for (let i = 0; i < positions.count; i++) positions.setX(i, positions.getX(i) + 1)
    positions.needsUpdate = true
    expect(read().map(source => source.kind)).toEqual(['car', 'fire'])
    scene.getObjectByName('terrain')!.removeFromParent()
    expect(read()).toEqual([])
    const { scene: openSea, read: readSea } = setup()
    openSea.add(place('city-ferry-traffic', [0.70, 0, 0.715]))
    expect(readSea(0, new Vector3(0.70, 0, 0.715))).toEqual([])
  })

  it('uses visible building instances and shallow vertices indexed by the ocean mesh', () => {
    const { scene, read } = setup()
    const geometry = new BufferGeometry()
      .setAttribute('position', new BufferAttribute(new Float32Array([0, 0, 1, 0, 0.02, 1, -0.02, 0, 1]), 3))
      .setAttribute('oceanDepth', new BufferAttribute(new Float32Array([0.002, 0.04, 0.03]), 1))
      .setIndex([0, 1, 2])
    const ocean = new Mesh(geometry, new ShaderMaterial({ uniforms: { uTide: { value: 0 } } }))
    ocean.name = 'ocean'
    scene.add(ocean, place('settlement-roof', [0, 0, 1.06], [0.03, 0, 1.05]))

    expect(read().map(source => source.kind)).toEqual(['village', 'shore'])
    ocean.material.uniforms.uTide.value = 0.01
    ocean.scale.setScalar(1.01)
    expect(read(0.01).map(source => source.kind)).toEqual(['village'])
  })

  it('uses rendered rain streaks only when their climate atlas supports rain', () => {
    const { scene, read } = setup()
    const pixels = new Uint8Array([255, 0, 255, 255])
    const texture = new DataTexture(pixels, 1, 1)
    const geometry = new BufferGeometry()
      .setAttribute('position', new BufferAttribute(new Float32Array([0, 0, 1.02, 0, 0, 1.02]), 3))
      .setAttribute('aPhase', new BufferAttribute(new Float32Array([0.4, 0.4]), 1))
    const rain = new LineSegments(geometry, new ShaderMaterial({ vertexShader: precipitationVertex,
      uniforms: { uClock: { value: new Vector2() }, uClimate: { value: texture } } }))
    scene.add(rain)
    expect(read().map(source => source.kind)).toEqual(['rain'])
    pixels[2] = 0
    expect(read()).toEqual([])
    pixels[2] = 255
    rain.visible = false
    expect(read()).toEqual([])
  })
})
