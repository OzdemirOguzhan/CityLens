// Colour scale of the sun-hours map: one orange hue, light → dark as the hours grow (monotonic in lightness,
// OKLCH L 0.95 → 0.43). Fixed range 0–5 h on every date, so two days can be compared by colour. Zero hours
// is a separate neutral grey: "no direct sun" is a different statement from "a little sun".
import * as THREE from 'three';

export const HOURS_MAX = 5;
export const HOURS_YEAR_MAX = 500; // the year map: 99 % of the FZK-Haus floor points stay below it
export const HOURS_RAMP = ['#fdebcb', '#fcc687', '#f19a4b', '#d76e26', '#b14c17', '#843312'];
export const NO_SUN = '#b8bec5';

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
const STOPS = HOURS_RAMP.map(rgb);
const GREY = rgb(NO_SUN);

/** sRGB [r,g,b] (0–1) for a number of minutes, on a 0–`max` hours scale. */
export function hoursColor(minutes, max = HOURS_MAX) {
  if (!(minutes > 0)) return GREY;
  const t = Math.min(1, minutes / 60 / max) * (STOPS.length - 1);
  const i = Math.min(STOPS.length - 2, Math.floor(t)), f = t - i;
  return STOPS[i].map((c, k) => c + (STOPS[i + 1][k] - c) * f);
}

/** Linear-RGB colour per grid cell, for the scene's vertex colours. */
export function hoursColors(minutes, max = HOURS_MAX) {
  const out = new Float32Array(minutes.length * 3);
  const c = new THREE.Color();
  for (let i = 0; i < minutes.length; i++) {
    c.setRGB(...hoursColor(minutes[i], max), THREE.SRGBColorSpace);
    out[3 * i] = c.r; out[3 * i + 1] = c.g; out[3 * i + 2] = c.b;
  }
  return out;
}

/** CSS gradient for the legend bar, from 0 to the scale's maximum. */
export const hoursGradient = () => `linear-gradient(to right, ${HOURS_RAMP.join(', ')})`;
