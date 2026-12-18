// Clear-sky irradiance on a window and the solar heat it lets in.
//
// ASHRAE clear-sky model (Handbook of Fundamentals; constants as tabulated in the EnergyPlus Engineering
// Reference, "ASHRAE Clear Sky Solar Model", Table 20, 21st of each month, base year 1964):
//   direct normal       E_DN = A / exp(B / sin β)
//   diffuse horizontal  E_d  = C · E_DN
//   on a surface        direct  E_DN · cos θ · (sunlit share of the glass)
//                       sky     C · E_DN · F_sky          F_sky = (1 + cos Σ)/2 = 0.5 for a wall, less when the
//                                                         reveal or eaves hide part of that sky
//                       ground  E_DN · (C + sin β) · ρ · (1 − cos Σ)/2
// The model describes a cloudless day: it is an upper bound, and usually above even real clear days.

// [A W/m², B, C] on the 21st of Jan … Dec
export const ASHRAE = [
  [1202, 0.141, 0.103], [1187, 0.142, 0.104], [1164, 0.149, 0.109], [1130, 0.164, 0.120],
  [1106, 0.177, 0.130], [1092, 0.185, 0.137], [1093, 0.186, 0.138], [1107, 0.182, 0.134],
  [1136, 0.165, 0.121], [1166, 0.152, 0.111], [1190, 0.144, 0.106], [1204, 0.141, 0.103],
];

export const GROUND_REFLECTANCE = 0.2;
export const DEFAULT_G = 0.6; // total solar energy transmittance of the glazing (double glazing)
export const DEFAULT_GLASS_SHARE = 0.7; // glass / opening: the file's window polygons are whole openings, no frames

/** A, B, C for a date, linear between the 21sts. */
export function ashraeConstants(year, month, day) {
  const t = Date.UTC(year, month - 1, day);
  let m0 = month - 1, y0 = year;
  if (day < 21) { m0 -= 1; if (m0 < 0) { m0 = 11; y0 -= 1; } }
  const m1 = (m0 + 1) % 12, y1 = m0 === 11 ? y0 + 1 : y0;
  const t0 = Date.UTC(y0, m0, 21), t1 = Date.UTC(y1, m1, 21);
  const f = (t - t0) / (t1 - t0);
  return ASHRAE[m0].map((v, k) => v + (ASHRAE[m1][k] - v) * f);
}

/** Direct normal and diffuse horizontal irradiance (W/m²) for a sun altitude (degrees). */
export function clearSky(altitude, [A, B, C]) {
  if (altitude <= 0) return { dn: 0, dh: 0 };
  const dn = A / Math.exp(B / Math.sin((altitude * Math.PI) / 180));
  return { dn, dh: C * dn };
}

/**
 * Angle modifier of the glazing: share of the normal-incidence transmittance at incidence angle θ (cos θ given).
 * ASHRAE form 1 − b0 (1/cos θ − 1), b0 = 0.1, never below 0. Diffuse light uses its hemispherical average.
 */
const B0 = 0.1;
export const angleModifier = (cosTheta) => (cosTheta <= 0 ? 0 : Math.max(0, 1 - B0 * (1 / cosTheta - 1)));
export const DIFFUSE_MODIFIER = (() => { // ∫ K(θ) cos θ sin θ dθ / ∫ cos θ sin θ dθ over 0…90°
  let num = 0, den = 0;
  for (let i = 0; i < 9000; i++) {
    const th = ((i + 0.5) / 9000) * (Math.PI / 2), w = Math.cos(th) * Math.sin(th);
    num += angleModifier(Math.cos(th)) * w; den += w;
  }
  return num / den;
})();

/**
 * Sky view of a vertical window from its sky mask (Uint8Array 90 × 360, 1 = open; the layout of point.js): the factor
 * F_sky for isotropic diffuse light, 0.5 when nothing hides the sky in front of the window.
 */
export function skyViewFactor(mask, normal, offset = 0) {
  const d = Math.PI / 180;
  let sum = 0;
  for (let a = 0; a < 90; a++) {
    const alt = (a + 0.5) * d, ca = Math.cos(alt);
    for (let z = 0; z < 360; z++) {
      if (!mask[offset + a * 360 + z]) continue;
      const az = (z + 0.5) * d;
      const cosT = (Math.sin(az) * normal[0] + Math.cos(az) * normal[1]) * ca; // vertical window: normal[2] = 0
      if (cosT > 0) sum += cosT * ca * d * d;
    }
  }
  return sum / Math.PI;
}

/**
 * Irradiance on one window at one instant, and the share that gets through the glazing, per m² of opening.
 * sun: sunPosition() result; lit: sunlit share of the glass (0–1); fSky: sky view factor.
 * Returns { incident, direct, sky, ground, transmitted } in W/m² of window (transmitted before g and glass share).
 */
export function windowIrradiance(sun, consts, normal, lit, fSky) {
  const { dn, dh } = clearSky(sun.altitude, consts);
  if (!dn) return { incident: 0, direct: 0, sky: 0, ground: 0, transmitted: 0 };
  const v = sun.vector;
  const cosT = v[0] * normal[0] + v[1] * normal[1] + v[2] * (normal[2] || 0);
  const direct = cosT > 0 ? dn * cosT * lit : 0;
  const sky = dh * fSky;
  const ground = (dn * Math.sin((sun.altitude * Math.PI) / 180) + dh) * GROUND_REFLECTANCE * 0.5;
  const transmitted = direct * angleModifier(cosT) + (sky + ground) * DIFFUSE_MODIFIER;
  return { incident: direct + sky + ground, direct, sky, ground, transmitted };
}
