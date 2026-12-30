import { eveningLightSlots } from './planetWeather'

const composite = `
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
`

export const hashNoise = `
float hash(vec3 p) {
  p = fract(p * vec3(0.1031, 0.11369, 0.13787));
  p += dot(p, p.yzx + 19.19);
  return fract((p.x + p.y) * p.z);
}
float noise3(vec3 p) {
  vec3 b = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash(b), hash(b + vec3(1,0,0)), f.x),
                 mix(hash(b + vec3(0,1,0)), hash(b + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash(b + vec3(0,0,1)), hash(b + vec3(1,0,1)), f.x),
                 mix(hash(b + vec3(0,1,1)), hash(b + vec3(1,1,1)), f.x), f.y), f.z);
}
`

export const climateSampling = `
uniform sampler2D uClimate;
vec4 climateAt(vec3 n) {
  vec2 uv = vec2(atan(n.z, n.x) * 0.15915494, asin(clamp(n.y, -1.0, 1.0)) * 0.31830989) + 0.5;
  return texture2D(uClimate, uv);
}
`

export const eveningLighting = `
#define EVENING_LIGHTS ${eveningLightSlots}
uniform vec4 uCityLights[EVENING_LIGHTS];
`

export const surfaceVertex = `
varying vec3 vWorld;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`

export const oceanVertex = `
attribute float oceanDepth;
uniform float uTide;
varying float vDepth;
varying vec3 vWorld;
void main() {
  vDepth = oceanDepth + uTide;
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`

export const oceanFragment = `
uniform vec2 uClock;
#define uTime uClock.x
uniform vec3 uSun;
#define uDusk uClock.y
${eveningLighting}
varying float vDepth;
varying vec3 vWorld;
${hashNoise}

void main() {
  if (vDepth < -0.00006) discard;
  vec3 n = normalize(vWorld);
  vec3 view = normalize(cameraPosition - vWorld);
  float daylight = 0.50 + 0.50 * smoothstep(-0.74, 0.7, dot(n, uSun));
  float depth = smoothstep(0.001, 0.041, vDepth);
  vec3 current = n * 95.0;
  current += vec3(noise3(n * 21.0 + uTime * 0.025)) * 2.4;
  float waveA = sin(dot(current, vec3(1.37, 0.88, 0.43)) + uTime * 1.55);
  float waveB = sin(dot(current, vec3(-0.45, 1.13, 1.05)) - uTime * 1.21);
  float waveC = sin(dot(current, vec3(2.42, 0.62, -1.08)) + uTime * 2.7);
  float nearBlend = 1.0 - smoothstep(0.35, 2.5, distance(cameraPosition, vWorld));
  vec3 perturb = vec3(waveA + waveC * 0.25, waveB, (waveA - waveB) * 0.67);
  vec3 perturbed = normalize(n + perturb * mix(0.021, 0.038, nearBlend));

  vec3 deep = mix(vec3(0.003, 0.061, 0.116), vec3(0.009, 0.133, 0.202), noise3(n * 11.0));
  vec3 lagoon = mix(vec3(0.008, 0.24, 0.26), vec3(0.027, 0.42, 0.34), 1.0 - depth);
  vec3 color = mix(lagoon, deep, depth) * daylight;
  vec3 nightSea = mix(vec3(0.007, 0.020, 0.055), vec3(0.011, 0.053, 0.103), (1.0 - depth) * 0.76);
  color = mix(color, nightSea * (0.69 + 0.31 * daylight), uDusk);
  float crest = smoothstep(1.42, 1.97, waveA + waveB * 0.55 + waveC * 0.37);
  color += mix(vec3(0.034, 0.125, 0.16), vec3(0.014, 0.038, 0.065), uDusk)
    * crest * mix(1.0, 0.56, depth) * daylight;
  float bent = max(0.0, dot(reflect(-uSun, perturbed), view));
  float specular = pow(bent, 31.0) * 0.19 + pow(bent, 155.0) * 0.74;
  color += specular * mix(vec3(1.0, 0.68, 0.34), vec3(1.30, 0.54, 0.19), uDusk);
  color += pow(1.0 - max(0.0, dot(view, perturbed)), 4.0) * mix(vec3(0.019, 0.12, 0.175), vec3(0.009, 0.038, 0.083), uDusk);

  float waveMask = noise3(n * 141.0 + vec3(uTime * 0.09, 0.0, 0.0));
  float shore = 1.0 - smoothstep(0.00048, 0.0026 + waveMask * 0.0014, vDepth);
  float lace = 1.0 - smoothstep(0.08, 0.35, abs(sin(vDepth * 1040.0 + waveMask * 2.7 - uTime * 1.42)));
  lace *= smoothstep(0.29, 0.63, waveMask) * (1.0 - smoothstep(0.002, 0.013, vDepth));
  vec3 foam = mix(vec3(0.39, 0.78, 0.85), vec3(0.085, 0.22, 0.36), uDusk);
  float foamStrength = (shore * (0.32 + waveMask * 0.58) + lace * 0.4) * daylight;
  color = mix(color, foam, foamStrength * (1.0 - 0.60 * uDusk));
  if (uDusk > 0.001) {
    float glow = 0.0;
    vec3 lateral = cross(n, view);
    for (int i = 0; i < EVENING_LIGHTS; i++) {
      vec4 source = uCityLights[i];
      if (source.w == 0.0) break;
      if (source.w < 0.0) continue;
      vec3 offset = source.xyz - n;
      float distanceSquared = dot(offset, offset);
      if (distanceSquared > 0.0169) continue;
      float across = dot(offset, lateral) + (waveA - waveC) * 0.0015;
      float thread = exp(-across * across / (0.000024 + distanceSquared * 0.012));
      float reach = exp(-distanceSquared * 228.0) * (1.0 - smoothstep(0.008, 0.0169, distanceSquared));
      glow += source.w * thread * reach;
    }
    float ripple = smoothstep(-0.39, 0.91, waveA * 0.43 + waveB * 0.57 + waveC * 0.46);
    color += vec3(0.63, 0.25, 0.064) * glow * (0.08 + ripple * 0.87) * uDusk;
  }
  gl_FragColor = vec4(color, 1.0);
  ${composite}
}
`

export const atmosphereFragment = `
uniform vec3 uSun;
uniform vec2 uClock;
#define uDusk uClock.y
uniform float uRadius;
uniform float uHalo;
varying vec3 vWorld;

void main() {
  vec3 ray = normalize(vWorld - cameraPosition);
  float impact = length(cross(cameraPosition, ray)) / uRadius;
  float sunward = max(0.0, dot(normalize(vWorld), uSun));
  float dawn = pow(sunward, 4.0);
  vec3 color = mix(vec3(0.038, 0.53, 1.05), vec3(1.22, 0.53, 0.18), dawn * (0.62 + 0.32 * uDusk));
  float alpha;
  if (uHalo > 0.5) {
    float altitude = max(0.0, impact - 0.98);
    alpha = exp(-altitude * 35.0) * (1.0 - smoothstep(1.035, 1.115, impact)) * (0.67 + 0.22 * dawn);
  } else {
    float rim = smoothstep(0.81, 1.0, impact) * (1.0 - smoothstep(1.0, 1.062, impact));
    alpha = rim * (0.27 + 0.24 * dawn);
  }
  alpha *= 1.0 - uDusk * (uHalo > 0.5 ? 0.13 : 0.42);
  alpha *= smoothstep(1.027, 1.41, length(cameraPosition)) * step(0.0, dot(vWorld - cameraPosition, -cameraPosition));
  gl_FragColor = vec4(color, alpha);
  ${composite}
}
`

export const cloudFragment = `
uniform vec3 uSun;
uniform vec2 uClock;
#define uDusk uClock.y
#define uTime uClock.x
uniform float uSeed;
uniform float uRadius;
uniform vec3 uStorm;
#ifdef SIMULATED_CLIMATE
${climateSampling}
#endif
varying vec3 vWorld;
${hashNoise}

float cover(vec3 n, vec3 center, vec3 w) {
  vec3 d = (n - normalize(center)) * w;
  return max(0.0, 1.0 - dot(d, d));
}

float cloud(vec3 p, float band, float storm) {
  vec3 n = normalize(p);
  vec3 drift = n + vec3(sin(uTime * 0.048) * 0.06, sin(uTime * 0.031) * 0.015, sin(uTime * 0.042) * -0.024);
  float amount = cover(drift, vec3(-0.73, 0.42, 0.53), vec3(2.45, 14.0, 4.9));
  amount = max(amount, cover(drift, vec3(-0.42, -0.12, 0.93), vec3(3.35, 18.0, 5.2)) * 0.9);
  amount = max(amount, cover(drift, vec3(-0.84, -0.49, 0.37), vec3(2.25, 16.0, 4.7)) * 0.84);
  amount = max(amount, cover(drift, vec3(0.61, 0.46, 0.61), vec3(2.7, 16.0, 5.0)) * 0.89);
  amount = max(amount, cover(drift, vec3(0.84, -0.38, 0.51), vec3(2.95, 15.0, 5.5)) * 0.91);
  amount = max(amount, cover(drift, vec3(-0.44, 0.38, -0.77), vec3(3.1, 15.0, 3.5)));
  amount = max(amount, cover(drift, vec3(0.51, -0.32, -0.80), vec3(3.5, 14.0, 3.3)));
  #ifdef SIMULATED_CLIMATE
    amount = max(amount * 0.72, storm);
  #else
    if (dot(uStorm, uStorm) > 0.1) amount = max(amount, cover(n, uStorm, vec3(5.3, 10.0, 5.3)));
  #endif
  if (amount < 0.012) return 0.0;

  vec3 q = drift * vec3(21.0, 36.0, 24.0) + uSeed;
  float warp = noise3(q * 0.55) - 0.5;
  float density = noise3(q + warp * 1.9) * 0.66 + noise3(q * 2.47 - warp) * 0.24
    + noise3(q * 5.72) * 0.10;
  float shell = smoothstep(0.0, 0.24, band) * (1.0 - smoothstep(0.57, 1.0, band));
  return smoothstep(0.29, 0.77, density + amount * 0.43 - 0.25) * shell * sqrt(amount);
}

void main() {
  vec3 ray = normalize(vWorld - cameraPosition);
  float b = dot(cameraPosition, ray);
  float c = dot(cameraPosition, cameraPosition);
  float outer = uRadius + 0.16;
  float inner = uRadius + 0.026;
  float outerDisc = b * b - c + outer * outer;
  if (outerDisc < 0.0) discard;
  float start = max(0.0, -b - sqrt(outerDisc));
  float end = min(-b + sqrt(outerDisc), -b + 0.065);
  float ground = b * b - c + inner * inner;
  if (ground > 0.0) end = min(end, -b - sqrt(ground));
  if (end <= start) discard;
  #ifdef SIMULATED_CLIMATE
    vec4 local = climateAt(normalize(cameraPosition + ray * mix(start, end, 0.62)));
    float storm = local.a * smoothstep(0.34, 0.88, max(local.r, local.g));
    const int steps = 8;
  #else
    float storm = 0.0;
    const int steps = 10;
  #endif
  float stepLength = (end - start) / float(steps);
  vec3 color = vec3(0.0);
  float alpha = 0.0;
  float jitter = fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)) * 52.9829189);
  for (int i = 0; i < steps; i++) {
    vec3 p = cameraPosition + ray * (start + (float(i) + 0.32 + jitter * 0.34) * stepLength);
    float band = (length(p) - inner) / (outer - inner);
    float density = cloud(p, band, storm);
    if (density < 0.007) continue;
    vec3 n = normalize(p);
    vec3 towardsSun = p + uSun * 0.018;
    float selfShade = cloud(towardsSun, (length(towardsSun) - inner) / (outer - inner), storm);
    float lit = clamp(0.62 + (density - selfShade) * 1.15 + band * 0.15, 0.0, 1.0);
    float dawn = pow(max(0.0, dot(n, uSun)), 3.0);
    vec3 shade = mix(vec3(0.166, 0.230, 0.34), vec3(0.49, 0.258, 0.15), dawn);
    vec3 light = mix(vec3(0.86, 0.92, 0.98), vec3(1.0, 0.76, 0.52), dawn);
    shade *= 1.0 - storm * 0.48;
    shade = mix(shade, vec3(0.026, 0.044, 0.084), uDusk * 0.78);
    light = mix(light, mix(vec3(0.105, 0.157, 0.263), vec3(0.55, 0.26, 0.17), dawn), uDusk * 0.96);
    float fog = (1.0 - exp(-density * stepLength * 32.0)) * (1.0 - alpha);
    color += mix(shade, light, lit) * fog;
    alpha += fog;
    if (alpha > 0.96) break;
  }
  if (alpha < 0.012) discard;
  gl_FragColor = vec4(color / alpha, alpha * (0.83 - uDusk * 0.14));
  ${composite}
}
`

export const smokeVertex = `
uniform vec2 uClock;
#define uTime uClock.x
varying vec2 vUv;
varying float vLife;
attribute float aPhase;
void main() {
  vUv = uv;
  vec4 start = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  vec3 up = normalize(start.xyz);
  float phase = aPhase;
  float life = fract(phase + uTime * 0.22);
  vLife = life;
  vec3 drift = vec3(0.014, 0.003, -0.009) * life * life;
  start.xyz += up * (0.009 + life * 0.074) + drift;
  vec4 view = viewMatrix * start;
  float width = 0.007 + life * 0.027;
  view.xy += position.xy * vec2(width, width * 0.84);
  gl_Position = projectionMatrix * view;
}
`

export const smokeFragment = `
uniform vec2 uClock;
#define uTime uClock.x
varying vec2 vUv;
varying float vLife;
${hashNoise}
void main() {
  vec2 p = (vUv - 0.5) * 2.0;
  float swirl = noise3(vec3(p * 2.8 + vLife * 2.1, uTime * 0.21));
  float edge = 1.0 - smoothstep(0.16, 1.0, length(p) + swirl * 0.3);
  float fade = smoothstep(0.0, 0.12, vLife) * (1.0 - smoothstep(0.36, 1.0, vLife));
  vec3 color = mix(vec3(0.44, 0.47, 0.55), vec3(0.91, 0.83, 0.73), swirl);
  gl_FragColor = vec4(color, edge * fade * 0.37);
  ${composite}
}
`

export const precipitationVertex = `
uniform vec2 uClock;
uniform vec2 uSea;
attribute float aPhase;
#ifndef SNOWFALL
attribute float oceanDepth;
#endif
varying float vOpacity;
${climateSampling}

void main() {
  vec3 radial = normalize(position);
  vec4 climate = climateAt(radial);
  float cold = 1.0 - smoothstep(0.47, 0.53, climate.b);
  #ifdef SNOWFALL
    float amount = smoothstep(0.24, 0.79, max(climate.g, climate.r * cold)) * cold;
    float fall = fract(aPhase + uClock.x * 0.54);
    vec3 drift = vec3(-0.027, 0.0, 0.018) * fall;
    drift.x += sin(fall * 13.0 + aPhase * 29.0) * 0.008;
  #else
    float amount = smoothstep(0.42, 0.91, climate.r) * (1.0 - cold);
    float fall = fract(aPhase + uClock.x * 2.45);
    vec3 drift = vec3(-0.025, 0.0, 0.015) * fall;
  #endif
  float strength = amount * climate.a;
  if (strength < 0.015) {
    vOpacity = 0.0;
    gl_PointSize = 1.0;
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  float height = max(length(position), 1.0 + uSea.x);
  vec3 p = radial * (height + (1.0 - fall) * 0.095 + 0.004) + drift;
  #ifndef SNOWFALL
    p += (radial + vec3(0.24, 0.0, -0.15)) * oceanDepth;
  #endif
  vec4 view = viewMatrix * modelMatrix * vec4(p, 1.0);
  // From orbit, precipitation is subordinate to the ground and the settlement lights.
  float twilight = uClock.y * mix(0.30, 0.64, smoothstep(0.38, 2.2, -view.z));
  vOpacity = strength * (1.0 - twilight) * smoothstep(0.0, 0.12, fall) * (1.0 - smoothstep(0.83, 1.0, fall));
  #ifdef SNOWFALL
    gl_PointSize = clamp((1.5 + aPhase * 1.2) / max(0.34, -view.z), 1.35, 5.0);
  #endif
  gl_Position = projectionMatrix * view;
}
`

export const precipitationFragment = `
varying float vOpacity;
void main() {
  #ifdef SNOWFALL
    float flake = 1.0 - smoothstep(0.12, 0.5, length(gl_PointCoord - 0.5));
    gl_FragColor = vec4(0.83, 0.92, 1.0, vOpacity * flake * 0.87);
  #else
    gl_FragColor = vec4(0.53, 0.70, 0.82, vOpacity * 0.57);
  #endif
  ${composite}
}
`

export const riverVertex = `
varying vec3 vWorld;
varying vec3 vRiver;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  vRiver = color;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`

export const riverFragment = `
uniform vec2 uSea;
uniform vec2 uClock;
varying vec3 vWorld;
varying vec3 vRiver;

void main() {
  if (length(vWorld) < 1.00048 + uSea.x) discard;
  float ripples = 0.93 + 0.07 * sin(dot(vWorld, vec3(437.0, 205.0, 309.0)) - uClock.x * 2.4);
  gl_FragColor = vec4(vRiver * ripples * mix(vec3(1.0), vec3(0.23, 0.34, 0.53), uClock.y), 1.0);
  ${composite}
}
`
