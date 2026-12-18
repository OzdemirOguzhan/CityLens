// Drawing for the point card: the sky seen from a point with the sun's
// paths (SVG, polar: centre = overhead, edge = horizon, north up, equal steps of altitude), and the year carpet
// (canvas: days across, local clock time down).
import { SKY_ALT, SKY_AZ, SLOTS, skyOpen } from './point.js';

const SVG = 'http://www.w3.org/2000/svg';
const R = 100;
const RAD = Math.PI / 180;
const radius = (alt) => ((90 - Math.max(0, alt)) / 90) * R;
const pt = (az, r) => [r * Math.sin(az * RAD), -r * Math.cos(az * RAD)];
const xy = (az, alt) => pt(az, radius(alt));
const f = (v) => v.toFixed(2);

function el(name, attrs, parent) {
  const e = document.createElementNS(SVG, name);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  parent?.append(e);
  return e;
}

/** Annular sector between two altitude rings and two azimuths (degrees, clockwise from north). */
function sector(az0, az1, rOut, rIn) {
  const large = az1 - az0 > 180 ? 1 : 0;
  const [a, b] = [pt(az0, rOut), pt(az1, rOut)];
  let d = `M${f(a[0])},${f(a[1])}A${f(rOut)},${f(rOut)} 0 ${large} 1 ${f(b[0])},${f(b[1])}`;
  if (rIn < 1e-6) return `${d}L0,0Z`;
  const [c, e] = [pt(az1, rIn), pt(az0, rIn)];
  return `${d}L${f(c[0])},${f(c[1])}A${f(rIn)},${f(rIn)} 0 ${large} 0 ${f(e[0])},${f(e[1])}Z`;
}

/** Open sky as one SVG path: runs of open 1° cells per altitude row. */
function openSkyPath(mask) {
  const parts = [];
  for (let a = 0; a < SKY_ALT; a++) {
    const rOut = radius(a), rIn = radius(a + 1);
    let z = 0;
    while (z < SKY_AZ) {
      if (!mask[a * SKY_AZ + z]) { z++; continue; }
      const start = z;
      while (z < SKY_AZ && mask[a * SKY_AZ + z]) z++;
      if (z - start === SKY_AZ) { parts.push(sector(0, 180, rOut, rIn), sector(180, 360, rOut, rIn)); }
      else parts.push(sector(start, z, rOut, rIn));
    }
  }
  return parts.join('');
}

/** Polyline points split into runs where the sun reaches the point (open) and where it does not. */
function splitRuns(points, mask) {
  const runs = [];
  let cur = null;
  for (const p of points) {
    if (p.altitude <= 0) { cur = null; continue; }
    const open = skyOpen(mask, p.azimuth, p.altitude);
    const xyp = xy(p.azimuth, p.altitude);
    if (!cur || cur.open !== open) {
      const prev = cur?.pts[cur.pts.length - 1];
      cur = { open, pts: prev ? [prev] : [] }; // share the boundary point: no gaps
      runs.push(cur);
    }
    cur.pts.push(xyp);
  }
  return runs;
}
const polyline = (pts) => pts.map((p) => `${f(p[0])},${f(p[1])}`).join(' ');

/**
 * Draws the sky diagram. data: { mask, months: [{ month, label, points }], hourLines: [{ hour, points }],
 * lat }. Returns { setToday(points), setSun(az, alt | null) } for cheap updates.
 */
export function drawSky(svg, data) {
  svg.textContent = '';
  el('circle', { r: R, class: 'disk' }, svg);
  el('path', { d: openSkyPath(data.mask), class: 'open' }, svg);
  for (const alt of [30, 60]) el('circle', { r: radius(alt), class: 'ring' }, svg);
  for (const [t, az] of [['N', 0], ['E', 90], ['S', 180], ['W', 270]]) {
    const [x, y] = pt(az, R + 11);
    el('text', { x: f(x), y: f(y), class: 'label' }, svg).textContent = t;
  }
  for (const line of data.hourLines) {
    if (line.points.length < 2) continue;
    el('polyline', { points: polyline(line.points.map((p) => xy(p.azimuth, p.altitude))), class: 'hour' }, svg);
    if (line.hour % 3 === 0) {
      const p = line.points[0]; // winter end, nearest the southern horizon
      const [x, y] = pt(p.azimuth, radius(p.altitude) + 7);
      el('text', { x: f(x), y: f(y), class: 'hour-label' }, svg).textContent = String(line.hour);
    }
  }
  const blocked = el('g', {}, svg), open = el('g', {}, svg);
  for (const m of data.months) {
    for (const run of splitRuns(m.points, data.mask)) {
      if (run.pts.length < 2) continue;
      el('polyline', { points: polyline(run.pts), class: run.open ? 'path-open' : 'path-blocked' }, run.open ? open : blocked);
    }
  }
  for (const m of data.months) {
    if (!m.label) continue;
    // At azimuth ~205° (south-south-west) the paths lie far apart and clear of noon, where the sun often is.
    const up = m.points.filter((p) => p.altitude > 0);
    if (!up.length) continue;
    const at = up.reduce((a, b) => (Math.abs(b.azimuth - 205) < Math.abs(a.azimuth - 205) ? b : a));
    const [x, y] = xy(at.azimuth, at.altitude);
    el('text', { x: f(x - 3), y: f(y - 5), class: 'month-label', 'text-anchor': 'end' }, svg).textContent = m.label;
  }
  const today = el('polyline', { class: 'path-today' }, svg);
  const sun = el('circle', { r: 4.5, class: 'sun' }, svg);
  return {
    setToday(points) {
      today.setAttribute('points', polyline(points.filter((p) => p.altitude > 0).map((p) => xy(p.azimuth, p.altitude))));
    },
    setSun(az, alt) {
      sun.style.display = alt > 0 ? '' : 'none';
      if (alt > 0) { const [x, y] = xy(az, alt); sun.setAttribute('cx', f(x)); sun.setAttribute('cy', f(y)); }
    },
  };
}

/** Azimuth and altitude under a pointer event on the sky diagram, or null outside the horizon. */
export function skyAt(svg, e) {
  const m = svg.getScreenCTM();
  if (!m) return null;
  const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
  const r = Math.hypot(p.x, p.y);
  if (r > R) return null;
  return { azimuth: ((Math.atan2(p.x, -p.y) / RAD) + 360) % 360, altitude: 90 - (r / R) * 90 };
}

const CARPET_COLORS = [[0x16, 0x1b, 0x21], [0x6f, 0x5d, 0x3e], [0xf5, 0xb9, 0x42]]; // night, hidden, sun

/** Paints the carpet (Uint8Array days × SLOTS, 0/1/2) into the canvas, one pixel per 5 minutes. */
export function drawCarpet(canvas, carpet, days) {
  canvas.width = days;
  canvas.height = SLOTS;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(days, SLOTS);
  for (let d = 0; d < days; d++) {
    for (let s = 0; s < SLOTS; s++) {
      const c = CARPET_COLORS[carpet[d * SLOTS + s]], o = (s * days + d) * 4;
      img.data[o] = c[0]; img.data[o + 1] = c[1]; img.data[o + 2] = c[2]; img.data[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const monthName = (m) => MONTHS[m];

/** Axis labels: months across (centred on each month), hours down. */
export function carpetAxes(xEl, yEl, year, days) {
  xEl.textContent = '';
  for (let m = 0; m < 12; m++) {
    const start = (Date.UTC(year, m, 1) - Date.UTC(year, 0, 1)) / 864e5;
    const end = (Date.UTC(year, m + 1, 1) - Date.UTC(year, 0, 1)) / 864e5;
    const s = document.createElement('span');
    s.style.left = `${(((start + end) / 2) / days) * 100}%`;
    s.textContent = MONTHS[m];
    xEl.append(s);
  }
  yEl.textContent = '';
  for (let h = 0; h <= 24; h += 6) {
    const s = document.createElement('span');
    s.style.top = `${(h / 24) * 100}%`;
    s.textContent = String(h).padStart(2, '0');
    yEl.append(s);
  }
}
