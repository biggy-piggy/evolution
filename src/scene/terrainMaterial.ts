import type { DataTexture, IUniform, MeshStandardMaterial, Vector2, Vector3, Vector4 } from 'three'
import { climateSampling, eveningLighting, hashNoise } from './weatherShaders'

export interface TerrainWeather {
  uClimate: IUniform<DataTexture>
  uIce: IUniform<number>
  uClock: IUniform<Vector2>
  uSun: IUniform<Vector3>
  uCityLights: IUniform<Vector4[]>
}

const climateSurface = `
vec3 weatherNormal = normalize(vGround);
vec4 local = climateAt(weatherNormal);
float climateGrain = noise3(weatherNormal * 85.0);
float land = smoothstep(max(0.0015, uTide + 0.002), 0.016, height);
float grassland = land * (1.0 - smoothstep(0.055, 0.095, height));
float wet = smoothstep(0.42, 0.86, local.r + (climateGrain - 0.5) * 0.19) * grassland;
float arid = (1.0 - smoothstep(0.17, 0.42, local.r + (climateGrain - 0.5) * 0.13)) * grassland;
vec3 ground = diffuseColor.rgb;
float brightness = dot(ground, vec3(0.33, 0.54, 0.13));
vec3 fertile = max(ground * vec3(0.67, 1.16, 0.78), brightness * vec3(0.54, 0.92, 0.36));
vec3 dry = mix(ground * vec3(1.17, 0.99, 0.70), brightness * vec3(1.66, 1.19, 0.62), 0.51);
diffuseColor.rgb = mix(mix(ground, fertile, wet * 0.62), dry, arid * 0.77);

float alpineCold = (0.50 - local.b) + height * 1.22;
float snowLine = 0.104 - uIce * 0.061 - local.g * 0.039
  - max(0.0, abs(weatherNormal.y) - 0.25) * 0.043 + (climateGrain - 0.5) * 0.022;
float glacier = smoothstep(snowLine - 0.007, snowLine + 0.012, height)
  * smoothstep(0.012, 0.145, alpineCold + uIce * 0.025)
  * smoothstep(0.16, 0.76, max(local.g, uIce * 0.88));
float frost = smoothstep(0.48, 0.95, local.g + (climateGrain - 0.5) * 0.26)
  * smoothstep(0.014, 0.14, alpineCold) * 0.66;
vec3 snow = mix(vec3(0.37, 0.57, 0.70), vec3(0.83, 0.91, 0.94), climateGrain);
diffuseColor.rgb = mix(diffuseColor.rgb, snow, land * max(glacier, frost));
`

const eveningSurface = `
if (uClock.y > 0.001) {
  vec3 face = normalize(transformDirectionByInverseViewMatrix(normalize(normal), viewMatrix));
  float sunlight = max(0.0, dot(face, uSun));
  float ridges = smoothstep(0.068, 0.119, height) * pow(sunlight, 1.65);
  vec3 blueHour = outgoingLight * vec3(0.64, 0.82, 1.11) + vec3(0.009, 0.015, 0.029);
  blueHour += mix(vec3(0.25, 0.084, 0.025), vec3(0.54, 0.25, 0.13), clamp(brightness, 0.0, 1.0)) * ridges;

  float spill = 0.0;
  for (int i = 0; i < EVENING_LIGHTS; i++) {
    vec4 source = uCityLights[i];
    if (source.w == 0.0) break;
    vec3 offset = source.xyz - radial;
    float distanceSquared = dot(offset, offset);
    if (distanceSquared > 0.013) continue;
    float size = source.w > 0.0 ? 1.45 : 1.0;
    float falloff = exp(-distanceSquared * 870.0 * size) * 0.63
      + exp(-distanceSquared * 198.0 * size) * 0.34;
    float facing = dot(face, normalize(offset + radial * 0.023));
    spill += abs(source.w) * falloff * (0.49 + 0.51 * max(0.0, facing));
  }
  blueHour += vec3(0.41, 0.165, 0.048) * min(1.35, spill) * (0.54 + 0.32 * climateGrain + 0.24 * brightness);
  outgoingLight = mix(outgoingLight, blueHour, uClock.y);
  hazeTint = mix(hazeTint, vec3(0.021, 0.079, 0.18), uClock.y);
  haze *= 1.0 - 0.42 * uClock.y;
}
`

export function textureTerrain(shader: Parameters<MeshStandardMaterial['onBeforeCompile']>[0],
  tide: IUniform<number>, seaLevel: number, weather?: TerrainWeather) {
  shader.uniforms.uTide = tide
  shader.uniforms.uSeaLevel = { value: seaLevel }
  if (weather) Object.assign(shader.uniforms, weather)
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\nvarying vec3 vGround;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGround = position;')

  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>
varying vec3 vGround;
uniform float uTide;
uniform float uSeaLevel;
${hashNoise}
${weather ? `${climateSampling}
uniform float uIce;
uniform vec2 uClock;
uniform vec3 uSun;
${eveningLighting}` : ''}
`)
    .replace('#include <color_fragment>', `#include <color_fragment>
float height = length(vGround) - (1.0 + uSeaLevel);
float exposed = (1.0 - smoothstep(-0.002, 0.001, height))
  * smoothstep(uTide - 0.001, uTide + 0.004, height)
  * smoothstep(0.002, 0.015, -uTide);
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.65, 0.39, 0.17), exposed * 0.56);
${weather ? climateSurface : ''}
float relief = 0.0;
float detail = 1.0 - smoothstep(0.65, 2.85, length(vViewPosition));
if (detail > 0.0) {
  vec3 p = vGround * vec3(171.0, 228.0, 171.0);
  float patches = noise3(p);
  float pores = noise3(p * 3.03 + patches * 0.55);
  vec3 radial = normalize(vGround);
  float bands = sin((length(vGround) - 1.0) * 1570.0 + patches * 3.0);
  float slope = 1.0 - abs(dot(radial, normalize(transformDirectionByInverseViewMatrix(normalize(vNormal), viewMatrix))));
  float strata = smoothstep(0.13, 0.48, slope);
  float soil = (patches - 0.5) * 0.36 + (pores - 0.5) * 0.24;
  diffuseColor.rgb *= 1.0 + (soil + bands * 0.094 * strata) * detail;
  relief = ((pores - 0.5) * 0.00094 + (patches - 0.5) * 0.0016 + bands * strata * 0.00019) * detail;
}
`)
    .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
vec3 sigmaX = dFdx(-vViewPosition);
vec3 sigmaY = dFdy(-vViewPosition);
vec3 r1 = cross(sigmaY, normal);
vec3 r2 = cross(normal, sigmaX);
float determinant = dot(sigmaX, r1);
normal = normalize(max(abs(determinant), 0.000000001) * normal
  - sign(determinant) * (dFdx(relief) * r1 + dFdy(relief) * r2));
`)
    .replace('#include <opaque_fragment>', `
vec3 radial = normalize(vGround);
float grazing = 1.0 - max(0.0, dot(radial, normalize(cameraPosition - vGround)));
float haze = pow(grazing, 5.2) * smoothstep(0.6, 2.9, length(vViewPosition)) * 0.43;
vec3 hazeTint = vec3(0.043, 0.32, 0.55);
${weather ? eveningSurface : ''}
outgoingLight = mix(outgoingLight, hazeTint, haze);
#include <opaque_fragment>
`)
}
