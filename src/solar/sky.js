// Sky for the sunlight page: a dome around the camera with a colour
// gradient from the zenith to the horizon, a warm glow on the horizon towards the sun, a small sun disc and, at
// night, faint stars. Colours follow the sun's altitude through a few stops (night, twilight, golden hour, day).
// Low hill silhouettes on the horizon hint at the Upper Rhine plain: the Black Forest to the east and south-east,
// the Palatinate hills further off to the west, a line of woods all round. They are illustrative, drawn from no
// terrain data, and no calculation sees them.
// For looks only. No tone mapping: the floor maps keep exactly their legend colours.
import * as THREE from 'three';

// Colour stops by sun altitude (degrees), sRGB hex. glow: colour and strength of the horizon glow on the sun's side;
// ridge: colour of the hills (the near ones take most of it, the far ones less, the rest is haze).
export const SKY_STOPS = [
  { alt: -18, zenith: 0x070d18, horizon: 0x111a27, glow: 0x111a27, strength: 0, ridge: 0x05080e },
  { alt: -12, zenith: 0x0a1220, horizon: 0x1b2636, glow: 0x2a2f45, strength: 0.15, ridge: 0x0a0f17 },
  { alt: -6, zenith: 0x1d2b48, horizon: 0x5b5470, glow: 0xd9825f, strength: 0.55, ridge: 0x242433 },
  { alt: -1, zenith: 0x3d5a85, horizon: 0xd9a183, glow: 0xff9a5c, strength: 0.9, ridge: 0x4a4352 },
  { alt: 5, zenith: 0x5683b4, horizon: 0xeac9a2, glow: 0xffc27f, strength: 0.7, ridge: 0x666661 },
  { alt: 15, zenith: 0x4f86c2, horizon: 0xc6d9ea, glow: 0xffefd2, strength: 0.3, ridge: 0x72867c },
  { alt: 45, zenith: 0x4a80c0, horizon: 0xcde0f0, glow: 0xfffaf0, strength: 0.18, ridge: 0x7b8f86 },
];
// Overcast (daylight map): CIE overcast sky, the zenith brighter than the horizon; no glow, no sun.
export const OVERCAST = { zenith: 0xd9dde1, horizon: 0xb4bbc2, ridge: 0x8c9399 };

const DEG = Math.PI / 180;
// Hump of height 1 at compass azimuth c (degrees), falling to 0 at ±w.
const hump = (az, c, w) => { const d = Math.abs(((az - c + 540) % 360) - 180); return d < w ? 0.5 + 0.5 * Math.cos(Math.PI * d / w) : 0; };

/**
 * Height of the illustrative hills in degrees above the horizontal, by compass azimuth (0 = north, 90 = east).
 * near: woods all round and the Black Forest (E–SE, up to about 1.8°); far: hazier hills behind, the Palatinate
 * (W) and the Odenwald (NE).
 */
export function horizonProfile(az) {
  const a = az * DEG;
  const near = 0.22 + 0.05 * Math.sin(37 * a) + 0.035 * Math.sin(91 * a + 1)
    + 1.45 * hump(az, 120, 55) * (1 + 0.22 * Math.sin(11 * a) + 0.12 * Math.sin(29 * a + 2) + 0.06 * Math.sin(61 * a));
  const far = 0.4 + 0.08 * Math.sin(7 * a + 0.5)
    + 1.05 * hump(az, 285, 40) * (1 + 0.14 * Math.sin(13 * a + 1))
    + 0.6 * hump(az, 40, 28) * (1 + 0.1 * Math.sin(17 * a));
  return { near, far };
}

const HORIZON_MAX = 4; // degrees at byte 255 in the texture
function horizonTexture() {
  const n = 720, data = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    const { near, far } = horizonProfile((i + 0.5) * 360 / n);
    data[4 * i] = Math.round(Math.min(1, near / HORIZON_MAX) * 255);
    data[4 * i + 1] = Math.round(Math.min(1, far / HORIZON_MAX) * 255);
    data[4 * i + 3] = 255;
  }
  const tex = new THREE.DataTexture(data, n, 1);
  tex.wrapS = THREE.RepeatWrapping;
  tex.magFilter = tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

const col = (hex) => new THREE.Color(hex); // sRGB hex → linear working colour

/** Zenith, horizon and glow colours (linear) and the glow strength for a sun altitude in degrees. */
export function skyPalette(altitude) {
  const s = SKY_STOPS;
  let i = 0;
  while (i < s.length - 2 && altitude > s[i + 1].alt) i++;
  const a = s[i], b = s[i + 1];
  const t = Math.min(1, Math.max(0, (altitude - a.alt) / (b.alt - a.alt)));
  const k = t * t * (3 - 2 * t); // smooth between stops
  return {
    zenith: col(a.zenith).lerp(col(b.zenith), k),
    horizon: col(a.horizon).lerp(col(b.horizon), k),
    glow: col(a.glow).lerp(col(b.glow), k),
    ridge: col(a.ridge).lerp(col(b.ridge), k),
    strength: a.strength + (b.strength - a.strength) * k,
  };
}

const vertexShader = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = position; // the dome is a unit sphere around the camera: its points are view directions
    vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    gl_Position = p.xyww; // on the far plane: behind everything
  }`;

const fragmentShader = /* glsl */ `
  uniform vec3 uZenith, uHorizon, uGlow, uSunDir, uSunColor, uRidge;
  uniform float uGlowStrength, uSun, uStars;
  uniform sampler2D uHills; // r: near hills, g: far hills, in units of HORIZON_MAX degrees, by compass azimuth
  varying vec3 vDir;

  float hash(vec2 p) { // without sin(): stays uniform for large cell numbers on low-precision GPUs
    vec3 q = fract(vec3(p.xyx) * 0.1031);
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
  }

  void main() {
    vec3 d = normalize(vDir);
    float h = d.z; // z is up
    vec3 sky = mix(uHorizon, uZenith, pow(smoothstep(0.0, 0.75, h), 0.7));
    float c = max(dot(d, uSunDir), 0.0);
    // glow along the horizon on the sun's side, plus a halo round the sun
    float band = (1.0 - smoothstep(0.0, 0.35, h)) * smoothstep(-0.03, 0.04, h);
    sky += uGlow * uGlowStrength * (band * pow(c, 3.0) + 0.35 * pow(c, 24.0));
    // hills: elevation of this direction against the profile, soft-edged (about 0.05°)
    float elev = degrees(asin(clamp(h, -1.0, 1.0)));
    float az = mod(degrees(atan(d.x, d.y)) + 360.0, 360.0);
    vec2 hill = texture2D(uHills, vec2(az / 360.0, 0.5)).rg * ${HORIZON_MAX.toFixed(1)};
    float inNear = 1.0 - smoothstep(hill.x - 0.03, hill.x + 0.03, elev);
    float inFar = 1.0 - smoothstep(hill.y - 0.03, hill.y + 0.03, elev);
    float base = smoothstep(-2.0, 0.4, elev); // the feet of the hills fade into the haze over the plain
    sky = mix(sky, uRidge, max(inNear * 0.72, inFar * 0.4) * base);
    float open = 1.0 - max(inNear, inFar); // sky not hidden by a hill
    // sun disc (about 1.2° wide) with a soft rim
    sky = mix(sky, uSunColor, uSun * open * smoothstep(0.99975, 0.99990, c));
    // stars: one chance per 0.4° cell, only above the horizon
    if (uStars > 0.0 && h > 0.02 && open > 0.99) {
      vec2 cell = floor(vec2(atan(d.y, d.x), asin(h)) * 143.0);
      float r = hash(cell);
      if (r > 0.9965) sky += vec3(0.5, 0.55, 0.65) * uStars * (0.35 + 0.65 * (r - 0.9965) / 0.0035) * smoothstep(0.02, 0.2, h);
    }
    gl_FragColor = vec4(sky, 1.0);
    #include <colorspace_fragment>
  }`;

export class SkyDome {
  constructor() {
    this.uniforms = {
      uZenith: { value: new THREE.Color() }, uHorizon: { value: new THREE.Color() }, uGlow: { value: new THREE.Color() },
      uSunDir: { value: new THREE.Vector3(0, 0, 1) }, uSunColor: { value: new THREE.Color(0xfff3dc) },
      uGlowStrength: { value: 0 }, uSun: { value: 1 }, uStars: { value: 0 },
      uRidge: { value: new THREE.Color() }, uHills: { value: horizonTexture() },
    };
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 64, 32), new THREE.ShaderMaterial({
      uniforms: this.uniforms, vertexShader, fragmentShader, side: THREE.BackSide, depthWrite: false, fog: false,
    }));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -1000;
    // Follow the camera so the dome is always all around it.
    this.mesh.onBeforeRender = (renderer, scene, camera) => {
      this.mesh.position.copy(camera.position);
      this.mesh.scale.setScalar(camera.far * 0.5);
      this.mesh.updateMatrixWorld();
    };
    this.horizon = new THREE.Color();
    this.zenith = new THREE.Color();
  }

  /**
   * Sun direction (unit vector, z up) and altitude in degrees; overcast = grey CIE-like sky without sun or glow.
   * Afterwards `horizon` and `zenith` hold the colours used (for the fog and the ambient light).
   */
  update(vector, altitude, overcast = false) {
    const p = skyPalette(altitude), u = this.uniforms;
    if (overcast) {
      const day = Math.min(1, Math.max(0, (altitude + 6) / 12)); // dark at night, full from 6° up
      p.zenith.lerp(col(OVERCAST.zenith), day);
      p.horizon.lerp(col(OVERCAST.horizon), day);
      p.ridge.lerp(col(OVERCAST.ridge), day);
      p.strength = 0;
    }
    u.uZenith.value.copy(p.zenith);
    u.uHorizon.value.copy(p.horizon);
    u.uGlow.value.copy(p.glow);
    u.uRidge.value.copy(p.ridge);
    u.uGlowStrength.value = p.strength;
    u.uSunDir.value.set(...vector).normalize();
    u.uSun.value = overcast ? 0 : Math.min(1, Math.max(0, (altitude + 0.8) / 1.6)); // sets below the horizon
    u.uStars.value = Math.min(1, Math.max(0, (-altitude - 8) / 6)) * (overcast ? 0 : 1);
    u.uSunColor.value.set(altitude < 8 ? 0xffd9a8 : 0xfff6e6);
    this.horizon.copy(p.horizon);
    this.zenith.copy(p.zenith);
  }
}
