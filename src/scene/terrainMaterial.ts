import type { IUniform, MeshStandardMaterial } from 'three'
import { hashNoise } from './weatherShaders'

export function textureTerrain(shader: Parameters<MeshStandardMaterial['onBeforeCompile']>[0],
  tide: IUniform<number>, seaLevel: number) {
  shader.uniforms.uTide = tide
  shader.uniforms.uSeaLevel = { value: seaLevel }
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\nvarying vec3 vGround;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGround = position;')

  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>
varying vec3 vGround;
uniform float uTide;
uniform float uSeaLevel;
${hashNoise}
`)
    .replace('#include <color_fragment>', `#include <color_fragment>
float height = length(vGround) - (1.0 + uSeaLevel);
float exposed = (1.0 - smoothstep(-0.002, 0.001, height))
  * smoothstep(uTide - 0.001, uTide + 0.004, height)
  * smoothstep(0.002, 0.015, -uTide);
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.65, 0.39, 0.17), exposed * 0.56);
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
outgoingLight = mix(outgoingLight, vec3(0.043, 0.32, 0.55), haze);
#include <opaque_fragment>
`)
}
