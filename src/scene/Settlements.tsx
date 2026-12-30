import { useFrame } from '@react-three/fiber'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AdditiveBlending, Color, DoubleSide, ExtrudeGeometry, NormalBlending, Shape, type InstancedMesh } from 'three'
import type { SceneLight } from './Atmosphere'
import { buildCityConnections, cityLinks, linkLayoutKey } from './cityConnections'
import type { CityGeometry, CityPart, CityShape } from './cityGeometry'
import { buildCitySites, seaBand, siteLayoutKey } from './citySites'
import { cityVehicles } from './cityModels'
import { CityTraffic } from './CityTraffic'
import { Inhabitants } from './Generations'
import { sculptFlame, sculptHearth, sculptShelter } from './models'
import type { ScenePlayback } from './playback'
import { ModelGeometry } from './Scenery'
import { SceneGeometry } from './SceneGeometry'
import type { Terrain } from './terrain'

const shelter = sculptShelter()
const hearth = sculptHearth()
const flame = sculptFlame()

const lightsVertex = `
varying vec2 vWindow;
varying vec3 vTint;
varying vec3 vRadial;
varying vec2 vMeters;
void main() {
  vWindow = uv;
  vRadial = instanceMatrix[3].xyz;
  vMeters = vec2(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz));
  vTint = vec3(1.0);
  #ifdef USE_INSTANCING_COLOR
    vTint = instanceColor;
  #endif
  gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
}
`
const lightsFragment = `
uniform vec3 uSun;
uniform vec2 uClock;
varying vec2 vWindow;
varying vec3 vTint;
varying vec3 vRadial;
varying vec2 vMeters;
void main() {
  float night = 1.0 - smoothstep(-0.2, 0.3, dot(normalize(vRadial), uSun));
  float intensity = mix(0.62, 1.90, max(night * 0.56, uClock.y * 0.92));
  #ifdef WINDOW_GRID
    vec2 grid = vec2(max(2.0, floor(vMeters.x / 0.0021 + 0.5)),
      max(2.0, floor(vMeters.y / 0.0040 + 0.5)));
    vec2 at = vWindow * grid;
    vec2 edge = abs(fract(at) - 0.5);
    vec2 aa = clamp(fwidth(at), vec2(0.015), vec2(0.22));
    vec2 panes = 1.0 - smoothstep(vec2(0.29, 0.24) - aa, vec2(0.29, 0.24) + aa, edge);
    float lit = step(0.26, fract(sin(dot(floor(at) + vRadial.xy * 91.0, vec2(12.9898, 78.233))) * 43758.5453));
    float glow = mix(panes.x * panes.y * lit, 0.22, smoothstep(0.19, 0.75, max(fwidth(at.x), fwidth(at.y))));
    // Keep an opaque, muted base between the luminous panes.
    vec3 glass = vec3(0.105, 0.145, 0.176) * mix(1.04, 0.46, night);
    gl_FragColor = vec4(glass + vTint * intensity * glow, 1.0);
  #else
    gl_FragColor = vec4(vTint * intensity, 1.0);
  #endif
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`

const windowDefines = { WINDOW_GRID: 1 }
const planeDefines = { 'light-strip': { STRIP: 1 }, halo: {}, shadow: { SHADOW: 1 } }

const planeVertex = `
varying vec2 vUv;
varying vec3 vTint;
varying float vOrbit;
void main() {
  vec3 center = (modelMatrix * instanceMatrix[3]).xyz;
  vOrbit = smoothstep(0.55, 2.45, length(cameraPosition - center));
  vUv = uv;
  vTint = vec3(1.0);
  #ifdef USE_INSTANCING_COLOR
    vTint = instanceColor;
  #endif
  vec3 expanded = position;
  #ifdef STRIP
    expanded.x *= mix(1.0, 1.65, vOrbit);
  #endif
  gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(expanded, 1.0);
}
`

const planeFragment = `
uniform vec2 uClock;
varying vec2 vUv;
varying vec3 vTint;
varying float vOrbit;
void main() {
  vec2 p = (vUv - 0.5) * 2.0;
  #ifdef SHADOW
    float coverage = 1.0 - smoothstep(0.19, 0.98, length(p));
    gl_FragColor = vec4(vTint, coverage * mix(0.73, 0.39, vOrbit));
  #else
    float dusk = mix(0.62, 1.0, uClock.y);
    #ifdef STRIP
      float tail = 1.0 - smoothstep(0.79, 1.0, abs(p.y));
      float core = exp(-p.x * p.x * mix(28.0, 6.0, vOrbit));
      float bloom = exp(-p.x * p.x * 4.5) * 0.26;
      float alpha = (core * mix(0.47, 0.82, vOrbit) + bloom) * tail * dusk;
    #else
      float radius2 = dot(p, p);
      float alpha = exp(-radius2 * 4.9) * (1.0 - smoothstep(0.49, 1.0, radius2))
        * mix(0.20, 0.55, vOrbit) * dusk;
    #endif
    gl_FragColor = vec4(vTint * 1.1, alpha);
  #endif
  #include <colorspace_fragment>
}
`

function roofGeometry() {
  const outline = new Shape().moveTo(-0.5, 0).lineTo(0.5, 0).lineTo(0, 1).closePath()
  return new ExtrudeGeometry(outline, { depth: 1, bevelEnabled: false }).translate(0, 0, -0.5)
}

function PartBatch({ shape, parts, light }: { shape: CityShape; parts: readonly CityPart[]; light: SceneLight }) {
  const batch = useRef<InstancedMesh>(null)
  const roof = useMemo(() => shape === 'roof' ? roofGeometry() : undefined, [shape])
  useLayoutEffect(() => () => roof?.dispose(), [roof])

  useLayoutEffect(() => {
    const mesh = batch.current
    if (!mesh) return
    const color = new Color()
    for (const [i, part] of parts.entries()) {
      mesh.setMatrixAt(i, part.matrix)
      mesh.setColorAt(i, color.setHex(part.tint))
    }
    mesh.instanceMatrix.needsUpdate = true
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
    mesh.computeBoundingSphere()
  }, [parts])

  const modeled = shape === 'shelter' || shape === 'hearth' || shape === 'flame' || shape === 'moored'
  const lit = shape === 'panel' || shape === 'lamp' || shape === 'cable'
  const plane = shape === 'light-strip' || shape === 'halo' || shape === 'shadow'
  return (
    <instancedMesh ref={batch} name={`settlement-${shape}`} args={[undefined, undefined, parts.length]}
      renderOrder={shape === 'shadow' ? 1 : plane ? 2 : 0}>
      {roof && <primitive attach="geometry" object={roof} />}
      {(shape === 'box' || shape === 'cable' || shape === 'cable-dark') && <boxGeometry />}
      {(shape === 'panel' || shape === 'panel-dark' || plane) && <planeGeometry />}
      {shape === 'lamp' && <icosahedronGeometry args={[0.5, 0]} />}
      {shape === 'cylinder' && <cylinderGeometry args={[0.40, 0.50, 1, 10]} />}
      {shape === 'cone' && <coneGeometry args={[0.5, 1, 8]} />}
      {modeled && <ModelGeometry model={shape === 'shelter' ? shelter : shape === 'hearth' ? hearth : shape === 'flame' ? flame : cityVehicles.sail} />}
      {plane ? <shaderMaterial uniforms={light} defines={planeDefines[shape]} vertexShader={planeVertex}
        fragmentShader={planeFragment} depthWrite={false} transparent
        blending={shape === 'shadow' ? NormalBlending : AdditiveBlending} />
        : lit ? <shaderMaterial uniforms={light} defines={shape === 'panel' ? windowDefines : undefined}
        vertexShader={lightsVertex} fragmentShader={lightsFragment} />
        : shape === 'flame' ? <meshBasicMaterial vertexColors color="#ffe7ac" />
          : <meshStandardMaterial vertexColors={modeled} roughness={0.83} />}
    </instancedMesh>
  )
}

function BuiltGeometry({ geometry, light }: { geometry: CityGeometry; light: SceneLight }) {
  const ground = useMemo(() => ({
    positions: Float32Array.from(geometry.positions), colors: Float32Array.from(geometry.colors),
  }), [geometry])
  return (
    <>
      {[...geometry.parts].map(([shape, parts]) => <PartBatch key={shape} shape={shape} parts={parts} light={light} />)}
      {ground.positions.length > 0 && (
        <mesh name="settlement-surface">
          <SceneGeometry position={ground.positions} color={ground.colors} computeNormals />
          <meshStandardMaterial vertexColors side={DoubleSide} roughness={0.96} />
        </mesh>
      )}
    </>
  )
}

function prepare(frame: ScenePlayback, terrain: Terrain) {
  const snapshot = frame.snapshot
  const links = cityLinks(snapshot)
  return {
    snapshot,
    frame,
    terrain,
    sitesKey: siteLayoutKey(frame.world, snapshot),
    linksKey: linkLayoutKey(snapshot, links),
    sites: buildCitySites(frame.world, terrain.sample, snapshot),
    links: buildCityConnections(frame.world, terrain.sample, links, seaBand(snapshot.seaLevel), snapshot.seaLevel),
  }
}

export function Settlements({ frame, terrain, light }: { frame: ScenePlayback; terrain: Terrain; light: SceneLight }) {
  const cache = useMemo(() => ({ current: prepare(frame, terrain) }), [frame, terrain])
  const [committed, setCommitted] = useState(cache.current)
  const layout = committed.frame === frame && committed.terrain === terrain ? committed : cache.current

  useFrame(() => {
    const snapshot = frame.snapshot
    const current = cache.current
    if (current.snapshot === snapshot) return
    current.snapshot = snapshot
    const sitesKey = siteLayoutKey(frame.world, snapshot)
    const links = cityLinks(snapshot)
    const linksKey = linkLayoutKey(snapshot, links)
    if (current.sitesKey === sitesKey && current.linksKey === linksKey) return
    const next = {
      snapshot, frame, terrain, sitesKey, linksKey,
      sites: current.sitesKey === sitesKey ? current.sites : buildCitySites(frame.world, terrain.sample, snapshot),
      links: current.linksKey === linksKey ? current.links
        : buildCityConnections(frame.world, terrain.sample, links, seaBand(snapshot.seaLevel), snapshot.seaLevel),
    }
    cache.current = next
    setCommitted(next)
  })

  return (
    <group name="societies">
      <BuiltGeometry geometry={layout.sites.geo} light={light} />
      <BuiltGeometry geometry={layout.links.geo} light={light} />
      <Inhabitants frame={frame} sites={layout.sites.sites} light={light} />
      <CityTraffic frame={frame} lanes={layout.links.traffic} light={light} />
    </group>
  )
}
