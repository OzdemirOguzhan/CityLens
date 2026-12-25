// OpenStreetMap under the model. The map images are Web Mercator tiles; they are stitched onto one canvas and draped
// over a flat mesh in the model's own CRS, whose texture coordinates come from each vertex's latitude / longitude.
// So the tiles bend to the model's grid and no forward projection is needed.
import { parseSrsName, locateModel, toLatLon } from './geo.js';

export const TILE = 256; // pixels
const MAX_ZOOM = 19;
const MAX_TILES = 64; // per view, to stay light on OpenStreetMap's donated servers
const MIN_HALF = 120; // metres; a single house still gets its street
const MAX_LAT = 85; // Web Mercator ends here
const SEGMENTS = 32;
const tileUrl = (z, x, y) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;

/**
 * How to get from source coordinates to latitude / longitude for the loaded models, or why that isn't possible.
 * Stricter than locateModel: geo.js ignores datum shifts, which is fine for the sun but puts a building in the wrong
 * street, so CRSs on the Bessel ellipsoid (DHDN Gauss-Krüger, Soldner Berlin) are refused.
 * @returns {{key:string, toLatLon:(x:number, y:number) => {lat:number, lon:number}} | {reason:string}}
 */
export function basemapLocator(models) {
  let found = null;
  for (const m of models) {
    const one = locatorFor(m);
    if (one.reason) return one;
    if (found && found.key !== one.key) return { reason: 'The files use different coordinate systems' };
    found ||= one;
  }
  return found || { reason: 'No file is open' };
}

function locatorFor({ srsName, bbox, geo }) {
  if (geo) {
    return {
      key: 'geographic',
      toLatLon(x, y) {
        const [lat, lon] = geo.frame.toGeographic(x, y);
        return { lat, lon };
      },
    };
  }
  if (!srsName) return { reason: 'The file does not name its coordinate system' };
  const { epsg, projection } = parseSrsName(srsName);
  if (!projection || projection.type === 'geographic') return { reason: 'This coordinate system is not supported for the map' };
  if (projection.ell === 'Bessel') return { reason: `${projection.label} can't be placed on the map accurately enough` };
  // Local coordinates under a projected CRS: near the grid's origin, or too far from its central meridian.
  const nearOrigin = [...bbox.min.slice(0, 2), ...bbox.max.slice(0, 2)].every((v) => Math.abs(v) < 10000);
  const place = nearOrigin ? null : locateModel(srsName, bbox);
  if (!place || Math.abs(place.lat) > MAX_LAT) return { reason: "The file's coordinates don't fit its coordinate system" };
  return { key: `EPSG:${epsg}`, toLatLon: (x, y) => toLatLon(x, y, projection) };
}

/** Web Mercator position, both axes 0–1 from the north-west corner. */
export function mercator({ lat, lon }) {
  const s = Math.sin((lat * Math.PI) / 180);
  return [lon / 360 + 0.5, 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)];
}

/**
 * The map patch around a box in source coordinates: a square mesh and the tiles that cover it.
 * @param box {{x:number, y:number, width:number, depth:number}} centre and size, metres
 * @returns {{half:number, z:number, x0:number, y0:number, cols:number, rows:number, positions:Float32Array,
 *   uvs:Float32Array, indices:number[]}} positions relative to the box centre
 */
export function planBasemap(locate, box) {
  const half = Math.max(MIN_HALF, Math.max(box.width, box.depth) * 0.8);
  const n = SEGMENTS + 1;
  const positions = new Float32Array(n * n * 3);
  const merc = [];
  let west = Infinity, east = -Infinity, north = Infinity, south = -Infinity;
  for (let j = 0, k = 0; j < n; j++) {
    for (let i = 0; i < n; i++, k += 3) {
      const dx = (i / SEGMENTS * 2 - 1) * half, dy = (j / SEGMENTS * 2 - 1) * half;
      positions[k] = dx;
      positions[k + 1] = dy;
      const [u, v] = mercator(locate(box.x + dx, box.y + dy));
      merc.push(u, v);
      west = Math.min(west, u); east = Math.max(east, u);
      north = Math.min(north, v); south = Math.max(south, v);
    }
  }
  let z = MAX_ZOOM, x0, y0, cols, rows;
  for (; ; z--) {
    const s = 2 ** z;
    x0 = Math.floor(west * s); y0 = Math.floor(north * s);
    cols = Math.floor(east * s) - x0 + 1; rows = Math.floor(south * s) - y0 + 1;
    if (cols * rows <= MAX_TILES || z === 0) break;
  }
  const uvs = new Float32Array(n * n * 2);
  for (let i = 0; i < merc.length; i += 2) {
    uvs[i] = (merc[i] * 2 ** z - x0) / cols;
    uvs[i + 1] = 1 - (merc[i + 1] * 2 ** z - y0) / rows;
  }
  const indices = [];
  for (let j = 0; j < SEGMENTS; j++) {
    for (let i = 0; i < SEGMENTS; i++) {
      const a = j * n + i;
      indices.push(a, a + 1, a + n, a + 1, a + n + 1, a + n);
    }
  }
  return { half, z, x0, y0, cols, rows, positions, uvs, indices };
}

/**
 * Draws a plan's tiles onto a canvas as they arrive.
 * @returns {{canvas:HTMLCanvasElement, cancel:() => void}} onTile runs after each tile, onDone(failed, total) at the end
 */
export function loadTiles({ z, x0, y0, cols, rows }, { onTile, onDone }) {
  const canvas = document.createElement('canvas');
  canvas.width = cols * TILE;
  canvas.height = rows * TILE;
  const g = canvas.getContext('2d');
  g.fillStyle = '#e6ebf0';
  g.fillRect(0, 0, canvas.width, canvas.height);
  const images = [];
  let cancelled = false, failed = 0, left = cols * rows;
  const settle = () => { if (--left === 0) onDone(failed, cols * rows); };
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const img = new Image();
      img.crossOrigin = 'anonymous'; // the canvas must stay readable for WebGL and screenshots
      img.onload = () => {
        if (cancelled) return;
        g.drawImage(img, c * TILE, r * TILE);
        onTile();
        settle();
      };
      img.onerror = () => {
        if (cancelled) return;
        failed++;
        settle();
      };
      img.src = tileUrl(z, x0 + c, y0 + r);
      images.push(img);
    }
  }
  return {
    canvas,
    cancel() {
      cancelled = true;
      for (const img of images) if (!img.complete) img.src = '';
    },
  };
}
