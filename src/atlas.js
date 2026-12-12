// Texture atlases: city models often give every wall its own small photo (Helsinki's Kalasatama model has ~48k).
// One texture and draw call per photo would crawl, so photos that are mapped inside their own bounds are packed onto a
// few large canvases ("pages") and each surface's texture coordinates are moved into its photo's spot on the page.

const PAD = 2; // pixels around each photo, filled with its stretched edges so filtering doesn't pull in a neighbour
const PAGE_BUDGET = 4; // pages' worth of pixels before photos are scaled down to fit

/**
 * Packs ImageBitmaps (already flipped so row 0 is the image's bottom) onto pages of `size` × `size`.
 * Returns { pages: HTMLCanvasElement[], tiles: Map(bitmap → { page, u0, v0, su, sv }) }, with u0/v0/su/sv in page
 * texture coordinates (row 0 of a page is v = 0, so the page texture is uploaded without flipping).
 */
export function packAtlas(bitmaps, size) {
  const maxSide = size / 4;
  let area = 0;
  for (const b of bitmaps) area += (Math.min(b.width, maxSide) + 2 * PAD) * (Math.min(b.height, maxSide) + 2 * PAD);
  const scale = Math.min(1, Math.sqrt((PAGE_BUDGET * size * size * 0.85) / area));

  const items = bitmaps.map((bitmap) => {
    const k = Math.min(scale, maxSide / Math.max(bitmap.width, bitmap.height));
    return { bitmap, w: Math.max(1, Math.round(bitmap.width * k)), h: Math.max(1, Math.round(bitmap.height * k)) };
  }).sort((a, b) => b.h - a.h || b.w - a.w);

  const pages = [];
  const tiles = new Map();
  let ctx = null, x = 0, y = 0, shelf = 0;
  const newPage = () => {
    const c = document.createElement('canvas');
    c.width = c.height = size;
    ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    pages.push(c);
    x = y = shelf = 0;
  };
  newPage();
  for (const it of items) {
    const w = it.w + 2 * PAD, h = it.h + 2 * PAD;
    if (x + w > size) { x = 0; y += shelf; shelf = 0; }
    if (y + h > size) newPage();
    const px = x + PAD, py = y + PAD;
    // Stretched copy underneath fills the padding with (roughly) the edge colours.
    ctx.drawImage(it.bitmap, x, y, w, h);
    ctx.drawImage(it.bitmap, px, py, it.w, it.h);
    tiles.set(it.bitmap, { page: pages.length - 1, u0: px / size, v0: py / size, su: it.w / size, sv: it.h / size });
    x += w;
    shelf = Math.max(shelf, h);
  }
  return { pages, tiles };
}
