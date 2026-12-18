// Fog for the sunlight page. Three.js fades with the distance from the
// camera, which washed out the neighbours at the back of the street and moved the lawn's edge whenever the camera
// moved. Here the page's own fog has two parts, both in the horizon's colour (scene.fog.color):
//
// - Horizon: by horizontal distance from the house (the scene's origin), from scene.fog.near (past the last
//   neighbour) to scene.fog.far (just inside the lawn's edge). Only the outer ring of lawn melts into the horizon;
//   wherever the camera is, nothing near the house is touched.
// - Haze: a little aerial perspective by distance from the camera, at most HAZE, so that what is far away is
//   slightly paler. It starts at 0.35 × fog.far from the camera and is full at 1.2 × fog.far.
//
// The page replaces three's fog shader chunks once, before any material is compiled; the CityLens viewer is a
// separate page and keeps three's own fog.
import * as THREE from 'three';

export const HAZE = 0.12;

let installed = false;

export function installFog() {
  if (installed) return;
  installed = true;
  const C = THREE.ShaderChunk;
  C.fog_pars_vertex = /* glsl */`
#ifdef USE_FOG
  varying float vFogDepth;
  varying vec2 vFogGround;
#endif
`;
  // World position from the view-space one: the view matrix is a rotation and a translation.
  C.fog_vertex = /* glsl */`
#ifdef USE_FOG
  vFogDepth = - mvPosition.z;
  vFogGround = ( transpose( mat3( viewMatrix ) ) * ( mvPosition.xyz - viewMatrix[ 3 ].xyz ) ).xy;
#endif
`;
  C.fog_pars_fragment = /* glsl */`
#ifdef USE_FOG
  uniform vec3 fogColor;
  varying float vFogDepth;
  varying vec2 vFogGround;
  #ifdef FOG_EXP2
    uniform float fogDensity;
  #else
    uniform float fogNear;
    uniform float fogFar;
  #endif
#endif
`;
  C.fog_fragment = /* glsl */`
#ifdef USE_FOG
  #ifdef FOG_EXP2
    float fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );
  #else
    float fogHorizon = smoothstep( fogNear, fogFar, length( vFogGround ) );
    float fogHaze = ${HAZE.toFixed(3)} * smoothstep( 0.35 * fogFar, 1.2 * fogFar, vFogDepth );
    float fogFactor = max( fogHorizon, fogHaze );
  #endif
  gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );
#endif
`;
}

/** Where the horizon fog starts and ends (metres from the house), for a house radius and the surroundings' reach. */
export function fogRange(radius, reach = 0) {
  const far = radius * 11.5; // the lawn ends at 12 radii
  const near = Math.min(far - radius * 2, Math.max(radius * 6, reach + radius));
  return { near, far };
}
