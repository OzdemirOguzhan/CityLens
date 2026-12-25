import { Viewer } from './viewer.js';
import { parseCityGML } from './parser.js';
import { styleFor, LOD_LABELS } from './colors.js';
import { renderMarkdown } from './markdown.js';
import { icon, fillIcons } from './icons.js';
import { createNavCube } from './navcube.js';
import { basemapLocator, planBasemap, loadTiles } from './basemap.js';
import sourcesMd from '/samples/SOURCES.md?raw';
import apacheLicenseUrl from '/samples/LICENSE-Apache-2.0.txt?url';

const $ = (id) => document.getElementById(id);

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return el;
}

fillIcons();

const viewer = new Viewer($('viewport'));
createNavCube(viewer, $('viewport'));

const state = {
  models: [],
  origin: null,
  lodVisible: new Map(),
  catVisible: new Map(),
  selection: null, // { model, obj, poly, point }
  sideBySide: false,
  storey: null, // active storey key (sortKey or height order, as string) or null for all
  ceilingsHidden: false, // floor mode hid CeilingSurface and should restore it on leaving
  expanded: new Set(), // tree node keys `${modelId}:${objIndex}`
  textures: true, // show appearance textures and materials
  theme: null, // chosen appearance theme name (files without it show their first theme)
  assets: { byPath: new Map(), byName: new Map() }, // image files opened alongside GML files (lower-case keys)
  basemap: false, // the user wants the map; it shows when the files can be placed on it
  geoFrame: null, // shared local metric frame of files in a geographic CRS (lat / lon), so their tiles line up
};
let modelSeq = 0;

// ---------------------------------------------------------------- loading

const GML_EXT = /\.(gml|xml|citygml)$/i;
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|avif|tiff?)$/i;
const TEXTURE_CONCURRENCY = 16;

/** Resolves `uri` against directory path `dir` ('a/b/'), folding './' and '../'. No leading slash. */
function joinPath(dir, uri) {
  let u = uri.replace(/\\/g, '/');
  try { u = decodeURIComponent(u); } catch { /* a literal '%': keep as written */ }
  const parts = [];
  for (const seg of (u.startsWith('/') ? u : dir + u).split('/')) {
    if (seg === '..') parts.pop();
    else if (seg && seg !== '.') parts.push(seg);
  }
  return parts.join('/');
}
const dirOf = (path) => path.slice(0, path.lastIndexOf('/') + 1);
const isAbsoluteUrl = (uri) => /^(https?:|data:|blob:)/i.test(uri);

function addAsset({ file, path }) {
  const key = path.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
  state.assets.byPath.set(key, file);
  const name = key.split('/').pop();
  if (!state.assets.byName.has(name)) state.assets.byName.set(name, []);
  state.assets.byName.get(name).push(file);
}

/**
 * Where a model's texture images come from: a function from imageURI to { url } or { file }, or null.
 * Bundled samples resolve next to the sample; opened files against the images opened or dropped with them
 * (same relative path first, else the same file name anywhere).
 */
function imageSource(source) {
  const dir = dirOf(source.path);
  if (source.kind === 'sample') {
    return (uri) => {
      if (isAbsoluteUrl(uri)) return { url: uri };
      const path = '/' + joinPath(dir, uri);
      // Names can hold spaces and '#' (PLATEAU's "Material #79.jpg"), which a URL needs escaped.
      const url = sampleImages[path] ?? (import.meta.env.DEV ? path.split('/').map(encodeURIComponent).join('/') : null);
      return url ? { url } : null;
    };
  }
  return (uri) => {
    if (isAbsoluteUrl(uri)) return { url: uri };
    const rel = joinPath(dir, uri).toLowerCase();
    const file = state.assets.byPath.get(rel) || state.assets.byName.get(rel.split('/').pop())?.[0];
    return file ? { file } : null;
  };
}

/**
 * Decodes the model's texture images that aren't loaded yet and turns them into textures (atlas pages for the many
 * small photos of city models); true if any new one arrived.
 */
async function loadTextures(model) {
  const sds = model.appearance?.surfaceData || [];
  // One decode per image: surface data often share an image.
  const jobs = new Map();
  for (const sd of sds) {
    // Textures dropped after the GPU ran out of memory stay dropped until the file is opened again.
    if (sd.type !== 'texture' || sd.texture || sd.status === 'dropped') continue;
    if (!jobs.has(sd.image)) jobs.set(sd.image, []);
    jobs.get(sd.image).push(sd);
  }
  if (!jobs.size) return false;
  const resolve = imageSource(model.source);
  const lists = [...jobs.values()];
  const total = lists.length;
  let next = 0, done = 0, loaded = 0, shown = 0;
  async function worker() {
    while (next < total) {
      const list = lists[next++];
      const src = resolve(list[0].image);
      let bitmap = null, status = 'missing';
      if (src) {
        try {
          bitmap = await viewer.decodeImage(src);
          status = 'ok';
          loaded++;
        } catch {
          status = 'unreadable';
        }
      }
      for (const sd of list) {
        sd.status = status;
        if (bitmap) { sd.bitmap = bitmap; sd.width = bitmap.width; sd.height = bitmap.height; }
      }
      done++;
      if (performance.now() - shown > 100) { shown = performance.now(); showLoading(`Loading textures… ${done.toLocaleString()} / ${total.toLocaleString()}`); }
    }
  }
  showLoading(`Loading textures… 0 / ${total.toLocaleString()}`);
  await Promise.all(Array.from({ length: Math.min(TEXTURE_CONCURRENCY, total) }, worker));
  if (loaded) {
    showLoading('Packing textures…');
    await new Promise((r) => setTimeout(r, 30));
    viewer.buildTextures(model);
  }
  return loaded > 0;
}

/** Appearance theme shown for a model: the chosen one if it has it, else its first; -1 for none. */
function themeIndexFor(model) {
  const themes = model.appearance?.themes;
  if (!state.textures || !themes?.length) return -1;
  const i = themes.indexOf(state.theme);
  return i >= 0 ? i : 0;
}

function applyAppearances() {
  for (const m of state.models) viewer.applyAppearance(m, themeIndexFor(m));
}

// Without this the view would just go blank. The geometry comes back by itself with the context; textures don't.
viewer.onContextLost = () => {
  const textured = state.models.some((m) => m.appearance?.surfaceData.some((sd) => sd.texture));
  for (const m of state.models) viewer.dropTextures(m);
  if (textured) {
    state.textures = false;
    state.texturesLost = true; // the next textured file switches them back on
    $('chk-tex').checked = false;
  }
  applyAppearances();
  renderAppearanceControls();
  if (!state.selection) renderProps();
  setTimeout(() => alert(textured
    ? 'The graphics card dropped the 3D view, most likely because it ran out of memory. The view has been restored '
      + 'without textures. Open fewer textured files at once, then open the file again to get its textures back.'
    : 'The graphics card dropped the 3D view and it has been restored.'));
};

/** Images opened after their GML: fill in the textures that were missing. */
async function retryMissingTextures() {
  for (const m of state.models) {
    if (m.source.kind !== 'file' || !m.appearance) continue;
    try {
      if (await loadTextures(m)) viewer.applyAppearance(m, themeIndexFor(m));
    } finally {
      hideLoading();
    }
  }
  if (!state.selection) renderProps();
}

async function loadText(text, fileName, source = { kind: 'file', path: fileName }) {
  showLoading(`Parsing ${fileName}…`);
  await new Promise((r) => setTimeout(r, 30)); // let the overlay paint
  try {
    const t0 = performance.now();
    const model = parseCityGML(text, fileName, { geoFrame: state.geoFrame });
    if (model.geo) state.geoFrame ||= model.geo.frame;
    model.id = ++modelSeq;
    model.source = source;
    model.visible = true;
    model.parseMs = performance.now() - t0;
    if (!model.polygons.length) throw new Error('No polygon geometry found in this file.');

    if (!state.origin) {
      const b = model.bbox;
      state.origin = [0, 1, 2].map((i) => Math.round((b.min[i] + b.max[i]) / 2));
    }
    // Reverse lookup for group membership.
    model.memberOf = new Map();
    for (const o of model.objects) {
      for (const ref of o.members) {
        const idx = model.idMap.get(ref);
        if (idx == null) continue;
        if (!model.memberOf.has(idx)) model.memberOf.set(idx, []);
        model.memberOf.get(idx).push(o.index);
      }
    }
    model.triangleCount = model.buckets.reduce((s, b) => s + b.triObject.length, 0);
    model.storeys = extractStoreys(model);
    applyLodDefaults(model);
    for (const b of model.buckets) if (!state.catVisible.has(b.category)) state.catVisible.set(b.category, true);

    viewer.addModel(model, state.origin);
    state.models.push(model);
    if (model.appearance) {
      if (state.theme == null) state.theme = model.appearance.themes[0];
      if (state.texturesLost) {
        state.texturesLost = false;
        state.textures = true;
        $('chk-tex').checked = true;
      }
      viewer.applyAppearance(model, themeIndexFor(model)); // materials show at once, textures once loaded
      if (await loadTextures(model)) viewer.applyAppearance(model, themeIndexFor(model));
    }
    for (const r of model.roots) state.expanded.add(`${model.id}:${r}`);

    if (!state.sideBySide && state.models.length > 1 && modelsFarApart()) state.sideBySide = true;
    refreshVisibility();
    refreshAll();
    relayout(state.models.length === 1 ? 'iso' : 'keep');
  } catch (err) {
    console.error(err);
    alert(`Could not load ${fileName}:\n${err.message}`);
  } finally {
    hideLoading();
  }
}

function applyLodDefaults(model) {
  const lods = new Set(model.buckets.map((b) => b.lod));
  const exterior = ['3', '2', '1'].find((l) => lods.has(l));
  const highest = ['4', '3', '2', '1', '0'].find((l) => lods.has(l));
  const preferred = exterior || highest;
  for (const l of lods) {
    if (state.lodVisible.has(l)) continue;
    let on = l === preferred;
    if (l === '?') on = true;
    if (!preferred && l === 'G') on = true;
    state.lodVisible.set(l, on);
  }
}

/** entries: [{ file, path }], path relative to what was opened or dropped. Images become texture sources. */
async function loadFiles(entries) {
  const images = entries.filter((e) => IMAGE_EXT.test(e.file.name) && !GML_EXT.test(e.file.name));
  const gmls = entries.filter((e) => !images.includes(e));
  for (const e of images) addAsset(e);
  for (const e of gmls) await loadText(await e.file.text(), e.file.name, { kind: 'file', path: e.path });
  if (images.length && !gmls.length) await retryMissingTextures();
}

/** Files of a drop, walking into dropped folders (textures usually sit in a sub-folder next to the GML). */
async function droppedFiles(dt) {
  // Entries must be taken before the first await: the drop's data store closes after the event.
  const entries = [...dt.items].map((it) => it.webkitGetAsEntry?.()).filter(Boolean);
  if (!entries.length) return [...dt.files].map((file) => ({ file, path: file.name }));
  const out = [];
  async function visit(entry) {
    if (entry.isFile) {
      const file = await new Promise((res, rej) => entry.file(res, rej));
      out.push({ file, path: entry.fullPath.replace(/^\/+/, '') });
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      for (;;) {
        const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
        if (!batch.length) break;
        for (const e of batch) await visit(e);
      }
    }
  }
  for (const e of entries) await visit(e);
  return out;
}

function showLoading(text) {
  $('loading-text').textContent = text;
  $('loading').hidden = false;
}
function hideLoading() { $('loading').hidden = true; }

function removeModel(model) {
  viewer.removeModel(model);
  state.models = state.models.filter((m) => m !== model);
  if (state.selection?.model === model) select(null);
  // Leave floor mode if no remaining file has the active storey; otherwise every file stays hidden
  // and the storey picker (the only way out) disappears with the list.
  if (state.storey != null && !storeyList().some((s) => s.key === state.storey)) setStorey(null);
  if (!state.models.length) {
    state.origin = null;
    state.geoFrame = null;
    state.lodVisible.clear();
    state.catVisible.clear();
    state.storey = null;
    state.ceilingsHidden = false;
  }
  refreshVisibility();
  refreshAll();
  if (state.models.length) relayout();
  else refreshBasemap();
  updateClipRange();
}

// ---------------------------------------------------------------- visibility

function refreshVisibility() {
  // In floor mode, files that don't have the chosen storey are hidden.
  for (const m of state.models) m.group.visible = m.visible && (state.storey == null || !!storeyOf(m));
  viewer.updateVisibility((model, b) =>
    model.visible && state.lodVisible.get(b.lod) !== false && state.catVisible.get(b.category) !== false);
  if (state.selection) highlightSelection(false);
}

// ---------------------------------------------------------------- panels

/** Textures toggle when a file has an appearance; theme picker when the files have more than one theme. */
function renderAppearanceControls() {
  const themes = [...new Set(state.models.flatMap((m) => m.appearance?.themes || []))];
  if (!state.models.some((m) => m.appearance)) state.theme = null;
  $('tex-toggle').hidden = !themes.length;
  const sel = $('theme-select');
  sel.hidden = themes.length < 2;
  sel.disabled = !state.textures;
  sel.replaceChildren(...themes.map((t) => h('option', { value: t }, t || '(no theme)')));
  if (state.theme != null) sel.value = state.theme;
}

function refreshAll() {
  renderAppearanceControls();
  renderFiles();
  renderLods();
  renderStoreys();
  renderClasses();
  renderTree();
  renderStatus();
  $('empty-state').hidden = state.models.length > 0;
  document.body.classList.toggle('no-files', !state.models.length);
  $('toggle-right').disabled = !state.models.length;
  if (!state.selection) renderProps(); // the overview follows the loaded files
}

// Filter sections fold under their header; the choice is remembered per viewer. Classes starts
// folded: the right panel's overview already lists them.
const FOLD_KEY = 'citylens.fold';
const FOLD_DEFAULTS = { classes: true };
let folded = { ...FOLD_DEFAULTS };
try { Object.assign(folded, JSON.parse(localStorage.getItem(FOLD_KEY) || '{}')); } catch { /* storage unavailable */ }

for (const sec of document.querySelectorAll('section.fold')) {
  const name = sec.dataset.fold;
  const head = sec.querySelector('.fold-head');
  head.prepend(h('span', { class: 'twisty' }, icon('chevron-right', 12)));
  head.tabIndex = 0;
  head.setAttribute('role', 'button');
  const apply = () => {
    sec.classList.toggle('closed', !!folded[name]);
    head.setAttribute('aria-expanded', String(!folded[name]));
  };
  const toggle = () => {
    folded[name] = !folded[name];
    try { localStorage.setItem(FOLD_KEY, JSON.stringify(folded)); } catch { /* storage unavailable */ }
    apply();
  };
  head.addEventListener('click', (e) => { if (!e.target.closest('button')) toggle(); });
  head.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target === head) { e.preventDefault(); toggle(); }
  });
  apply();
}

/** "3/5" when some are hidden, "5" when all are shown. */
const shownOf = (on, total) => (on < total ? `${on}/${total}` : String(total));

function renderFiles() {
  const ul = $('file-list');
  ul.replaceChildren();
  $('file-count').textContent = state.models.length ? state.models.length : '';
  // One file needs no "Files" header: its row says enough.
  $('files-section').classList.toggle('single', state.models.length === 1);
  if (!state.models.length) { ul.append(h('li', { class: 'empty' }, 'No files loaded')); return; }
  for (const m of state.models) {
    ul.append(h('li', { class: m.visible ? '' : 'off' },
      h('input', {
        type: 'checkbox', checked: m.visible, title: 'Show / hide',
        onchange: (e) => { m.visible = e.target.checked; refreshVisibility(); renderFiles(); },
      }),
      h('span', { class: 'fname', title: m.fileName }, m.fileName),
      h('span', { class: 'muted small' }, `v${m.version}`),
      h('button', { class: 'icon', title: 'Zoom to file', 'aria-label': 'Zoom to file', onclick: () => viewer.fitModel(m) }, icon('focus', 14)),
      h('button', { class: 'icon', title: 'Remove', 'aria-label': 'Remove', onclick: () => removeModel(m) }, icon('close', 14)),
    ));
  }
}

function countBy(keyFn) {
  const counts = new Map();
  for (const m of state.models) {
    if (!m.visible) continue;
    for (const b of m.buckets) counts.set(keyFn(b), (counts.get(keyFn(b)) || 0) + b.polygonCount);
  }
  return counts;
}

function renderLods() {
  const div = $('lod-list');
  div.replaceChildren();
  const counts = countBy((b) => b.lod);
  const order = ['0', '1', '2', '3', '4', 'G', '?'];
  for (const l of order) {
    if (!counts.has(l)) continue;
    const on = state.lodVisible.get(l) !== false;
    div.append(h('button', {
      class: 'vbtn' + (on ? ' on' : ''),
      'aria-pressed': String(on),
      title: `${LOD_LABELS[l] || l}: ${counts.get(l).toLocaleString()} polygons\nClick to toggle, Alt+click to show only this`,
      onclick: (e) => {
        if (e.altKey) for (const k of state.lodVisible.keys()) state.lodVisible.set(k, k === l);
        else state.lodVisible.set(l, !on);
        refreshVisibility(); renderLods();
      },
    }, LOD_LABELS[l] || l));
  }
  div.hidden = !div.children.length;
}

// ---------------------------------------------------------------- storeys

const STOREY_EPS = 0.05; // metres; keeps coplanar slabs of the next storey out of the band

/**
 * Finds CityGML 3.0 bldg:Storey objects. Each storey gets a Z band from its own geometry (or its
 * members'), running up to the next storey's floor. Storeys are ordered by the standard sortKey
 * when present, otherwise by height.
 */
function extractStoreys(model) {
  const objZ = new Map();
  for (const p of model.polygons) {
    if (p.object < 0) continue;
    const z = objZ.get(p.object);
    if (z) { z[0] = Math.min(z[0], p.zMin); z[1] = Math.max(z[1], p.zMax); }
    else objZ.set(p.object, [p.zMin, p.zMax]);
  }
  const rangeOf = (idx) => {
    if (objZ.has(idx)) return objZ.get(idx);
    let lo = Infinity, hi = -Infinity;
    for (const d of descendants(model, idx)) {
      const z = objZ.get(d);
      if (z) { lo = Math.min(lo, z[0]); hi = Math.max(hi, z[1]); }
    }
    return lo <= hi ? [lo, hi] : null;
  };

  const storeys = [];
  for (const o of model.objects) {
    if (o.type !== 'Storey') continue;
    const range = rangeOf(o.index);
    if (!range) continue;
    const sortKey = parseFloat(o.attributes.find((a) => a.name === 'sortKey')?.value);
    storeys.push({ obj: o.index, sortKey, label: (o.name || '').trim(), zMin: range[0], zMax: range[1] });
  }
  storeys.sort((a, b) => a.zMin - b.zMin);
  const bySortKey = storeys.every((s) => !Number.isNaN(s.sortKey));
  storeys.forEach((s, i) => {
    s.num = bySortKey ? s.sortKey : i;
    s.key = String(s.num);
    if (!s.label) s.label = `Storey ${i + 1}`;
    const next = storeys.slice(i + 1).find((n) => n.zMin > s.zMin + STOREY_EPS);
    s.bottom = s.zMin - STOREY_EPS;
    s.top = next ? next.zMin - STOREY_EPS : s.zMax + STOREY_EPS;
  });
  return storeys;
}

function storeyOf(model) {
  return state.storey == null ? null : model.storeys.find((s) => s.key === state.storey) || null;
}

/** Unified storey list across loaded files, sorted by storey number. */
function storeyList() {
  const map = new Map();
  for (const m of state.models) {
    for (const s of m.storeys) {
      if (!map.has(s.key)) map.set(s.key, { key: s.key, num: s.num, label: s.label, files: 0 });
      map.get(s.key).files++;
    }
  }
  return [...map.values()].sort((a, b) => a.num - b.num);
}

/** Pushes each model's storey band (in world Z) to the viewer. */
function applyStoreyFilter() {
  for (const m of state.models) {
    const s = storeyOf(m);
    if (!s) { viewer.setModelBand(m, null); continue; }
    const dz = m.group.position.z - state.origin[2];
    viewer.setModelBand(m, s.bottom + dz, s.top + dz);
  }
}

function setStorey(key) {
  const entering = key != null && state.storey == null;
  const leaving = key == null && state.storey != null;
  state.storey = key;
  // Ceilings cover the plan when looking down on a single storey.
  if (entering && state.catVisible.get('CeilingSurface')) {
    state.catVisible.set('CeilingSurface', false);
    state.ceilingsHidden = true;
  } else if (leaving && state.ceilingsHidden) {
    state.catVisible.set('CeilingSurface', true);
    state.ceilingsHidden = false;
  }
  applyStoreyFilter();
  refreshVisibility();
  renderClasses();
  renderStoreys();
  renderStatus();
}

function stepStorey(dir) {
  const list = storeyList();
  if (!list.length) return;
  const i = list.findIndex((s) => s.key === state.storey);
  if (i < 0) setStorey(list[dir > 0 ? 0 : list.length - 1].key);
  else setStorey(list[Math.min(list.length - 1, Math.max(0, i + dir))].key);
}

function renderStoreys() {
  const list = storeyList();
  $('storey-section').hidden = !list.length;
  const div = $('storey-list');
  div.replaceChildren();
  if (!list.length) return;
  const all = $('storey-all');
  all.classList.toggle('on', state.storey == null);
  all.setAttribute('aria-pressed', String(state.storey == null));
  const multi = state.models.length > 1;
  // Like a lift panel: the top storey sits at the top.
  div.append(...[...list].reverse().map((s) => {
    const on = state.storey === s.key;
    return h('button', {
      class: 'vbtn' + (on ? ' on' : ''),
      'aria-pressed': String(on),
      title: multi ? `${s.label} — present in ${s.files} of ${state.models.length} files` : s.label,
      onclick: () => setStorey(on ? null : s.key),
    }, h('span', { class: 'vbtn-text' }, s.label),
    multi && s.files < state.models.length && h('span', { class: 'count' }, `${s.files}/${state.models.length}`));
  }));
}

function renderClasses() {
  const ul = $('class-list');
  ul.replaceChildren();
  const counts = countBy((b) => b.category);
  const cats = [...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a));
  $('class-sum').textContent = cats.length
    ? shownOf(cats.filter((c) => state.catVisible.get(c) !== false).length, cats.length) : '';
  for (const c of cats) {
    const on = state.catVisible.get(c) !== false;
    ul.append(h('li', { class: on ? '' : 'off' },
      h('label', { title: 'Alt+click to show only this class' },
        h('input', {
          type: 'checkbox', checked: on,
          onclick: (e) => {
            if (e.altKey) {
              e.preventDefault();
              for (const k of state.catVisible.keys()) state.catVisible.set(k, k === c);
            } else state.catVisible.set(c, e.target.checked);
            state.ceilingsHidden = false; // a manual choice wins over the floor-mode restore
            refreshVisibility(); renderClasses();
          },
        }),
        h('span', { class: 'swatch', style: `background:${styleFor(c).color}` }),
        h('span', { class: 'cname' }, c),
        h('span', { class: 'count' }, counts.get(c)),
      ),
    ));
  }
}

function renderStatus() {
  const sb = $('statusbar');
  if (!state.models.length) { sb.textContent = ''; return; }
  const objs = state.models.reduce((s, m) => s + m.objects.length, 0);
  const polys = state.models.reduce((s, m) => s + m.polygons.length, 0);
  const tris = state.models.reduce((s, m) => s + m.triangleCount, 0);
  const srs = [...new Set(state.models.map((m) => m.srsName).filter(Boolean))].join(', ') || 'unknown CRS';
  const crsCount = new Set(state.models.map((m) => m.srsName)).size;
  const p = state.selection?.point;
  sb.replaceChildren(...[
    h('span', {
      class: 'sb-crs' + (crsCount > 1 ? ' warn' : ''),
      title: crsCount > 1 ? `Files use different coordinate reference systems: ${srs}` : srs,
    }, crsCount > 1 && icon('warning', 12), h('span', { class: 'sb-crs-text' }, srs)),
    state.sideBySide && h('span', { class: 'sb-badge' }, 'Side by side · not georeferenced'),
    state.storey != null && h('span', { class: 'sb-badge' },
      storeyList().find((s) => s.key === state.storey)?.label ?? `Storey ${state.storey}`),
    h('span', { class: 'sb-counts' },
      h('b', {}, objs.toLocaleString()), ' objects · ', h('b', {}, polys.toLocaleString()), ' polygons',
      h('span', { class: 'sb-tris' }, ' · ', h('b', {}, tris.toLocaleString()), ' triangles')),
    h('span', { class: 'sb-right' },
      p && h('span', { class: 'sb-coord', title: 'Picked point in the source CRS' },
        ...sourceCoords(state.selection.model, p).map(([k, v]) => [h('span', { class: 'k' }, k), v])),
      state.selection && h('button', {
        class: 'sel-chip', title: 'Show properties', onclick: () => setPanel('right', true),
      }, objLabel(state.selection.model.objects[state.selection.obj]))),
    basemapJob && h('span', { class: 'map-credit' },
      basemapJob.failed && 'Some of the map could not be loaded · ',
      h('a', { href: 'https://www.openstreetmap.org/copyright', target: '_blank', rel: 'noopener' }, MAP_CREDIT)),
  ].filter(Boolean));
}

// ---------------------------------------------------------------- side-by-side layout

const FAR_APART = 2000; // metres; beyond this, files are auto-arranged side by side

function applyArrangement() {
  if (!state.sideBySide) {
    for (const m of state.models) viewer.setModelOffset(m, 0, 0);
    return;
  }
  const boxes = state.models.map((m) => viewer.modelLocalBox(m));
  const maxSize = Math.max(...boxes.map((b) => Math.max(b.max.x - b.min.x, b.max.y - b.min.y)), 1);
  const gap = Math.max(5, maxSize * 0.3);
  let cursor = boxes.length ? boxes[0].min.x : 0;
  const base = boxes.length ? boxes[0].min.z : 0;
  state.models.forEach((m, i) => {
    const b = boxes[i];
    // Put every model on the first model's base elevation.
    viewer.setModelOffset(m, cursor - b.min.x, -(b.min.y + b.max.y) / 2, base - b.min.z);
    cursor += b.max.x - b.min.x + gap;
  });
}

function modelsFarApart() {
  const boxes = state.models.map((m) => viewer.modelLocalBox(m));
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      if (boxes[i].distanceToPoint(boxes[j].getCenter(boxes[j].min.clone())) > FAR_APART) return true;
    }
  }
  return new Set(state.models.map((m) => m.srsName)).size > 1;
}

function relayout(view = 'keep') {
  applyArrangement();
  applyStoreyFilter(); // bands are in world Z, which the arrangement may have shifted
  if (state.selection) highlightSelection(false);
  const box = viewer.visibleBox();
  viewer.updateGrid(box);
  refreshBasemap(box);
  viewer.fitTo(box, view);
  $('chk-side').checked = state.sideBySide;
  renderStatus();
  updateClipRange();
}

// ---------------------------------------------------------------- map under the model

const MAP_TITLE = $('map-toggle').title;
const MAP_CREDIT = '© OpenStreetMap contributors';
let basemapJob = null; // { key, cancel, failed }

/** Shows, moves or removes the map to match the switch and the loaded files. Nothing is requested while it is off. */
function refreshBasemap(box = viewer.visibleBox()) {
  const locator = state.sideBySide ? { reason: 'Turn off Side by side to see the map' } : basemapLocator(state.models);
  const on = state.basemap && !locator.reason;
  $('chk-map').disabled = !!locator.reason;
  $('chk-map').checked = on;
  $('map-toggle').title = locator.reason ? `Map not available: ${locator.reason}` : MAP_TITLE;
  if (!on) {
    basemapJob?.cancel();
    basemapJob = null;
    viewer.clearBasemap();
    return;
  }
  const x = (box.min.x + box.max.x) / 2, y = (box.min.y + box.max.y) / 2, z = box.min.z - 0.02;
  const area = { x: x + state.origin[0], y: y + state.origin[1], width: box.max.x - box.min.x, depth: box.max.y - box.min.y };
  const key = JSON.stringify([locator.key, area, z]);
  if (basemapJob?.key === key) return;
  basemapJob?.cancel();
  const plan = planBasemap(locator.toLatLon, area);
  const job = { key, failed: false };
  basemapJob = job;
  const { canvas, cancel } = loadTiles(plan, {
    onTile: () => viewer.updateBasemap(),
    onDone: (failed) => {
      job.failed = failed > 0;
      if (job.failed) renderStatus();
    },
  });
  job.cancel = cancel;
  viewer.setBasemap(plan, canvas, x, y, z);
}

// ---------------------------------------------------------------- panel toggles

const narrowQuery = window.matchMedia('(max-width: 900px)');

function panelOpen(side) {
  return narrowQuery.matches
    ? document.body.classList.contains(`show-${side}`)
    : !document.body.classList.contains(`hide-${side}`);
}

function setPanel(side, open) {
  if (narrowQuery.matches) {
    document.body.classList.toggle(`show-${side}`, open);
    // Only one floating panel at a time on narrow screens.
    if (open) document.body.classList.remove(`show-${side === 'left' ? 'right' : 'left'}`);
  } else {
    document.body.classList.toggle(`hide-${side}`, !open);
  }
  syncPanelButtons();
}

function syncPanelButtons() {
  $('toggle-left').classList.toggle('active', panelOpen('left'));
  $('toggle-right').classList.toggle('active', panelOpen('right'));
}

/** A model-local point back in the file's CRS: [[label, value], …] (latitude / longitude for geographic CRSs). */
function sourceCoords(model, p) {
  const o = state.origin;
  const x = p.x + o[0], y = p.y + o[1], z = (p.z + o[2]).toFixed(3);
  if (!model?.geo) return [['X', x.toFixed(3)], ['Y', y.toFixed(3)], ['Z', z]];
  const [lat, lon] = model.geo.frame.toGeographic(x, y);
  const ll = [['Lat', lat.toFixed(7)], ['Lon', lon.toFixed(7)]];
  return [...(model.geo.latFirst ? ll : ll.reverse()), ['H', z]];
}

function fmtPoint(p, model) {
  return sourceCoords(model, p).map(([k, v]) => `${k} ${v}`).join('  ');
}

// ---------------------------------------------------------------- tree

const TYPE_ICON = {
  Building: 'building', BuildingPart: 'building', Room: 'room', BuildingRoom: 'room', CityObjectGroup: 'group',
  Door: 'door', Window: 'window', DoorSurface: 'door', WindowSurface: 'window',
  BuildingInstallation: 'installation', IntBuildingInstallation: 'installation', GenericCityObject: 'generic',
};

function objLabel(o) {
  return o.name || o.id || `(${o.type})`;
}

function renderTree() {
  const tree = $('tree');
  const q = $('search').value.trim().toLowerCase();
  tree.replaceChildren();
  if (q) return renderSearch(tree, q);
  for (const m of state.models) {
    const ul = h('ul', { class: 'tree-root' });
    appendChildren(ul, m, m.roots, 'root');
    tree.append(h('div', { class: 'tree-file' }, m.fileName), ul);
  }
}

/**
 * Splits a sibling list into single objects and runs of the same CityGML type. A type is folded
 * under one group row when it occurs more than once among siblings of mixed types; when every
 * sibling has the same type the parent already acts as the group, so nothing is folded.
 */
function siblingGroups(model, ids) {
  const byType = new Map();
  for (const i of ids) {
    const t = model.objects[i].type;
    if (!byType.has(t)) byType.set(t, []);
    byType.get(t).push(i);
  }
  if (byType.size < 2) return ids.map((i) => ({ obj: i }));
  const out = [];
  const emitted = new Set();
  for (const i of ids) {
    const t = model.objects[i].type;
    const run = byType.get(t);
    if (run.length < 2) out.push({ obj: i });
    else if (!emitted.has(t)) { emitted.add(t); out.push({ type: t, ids: run }); }
  }
  return out;
}

const groupKey = (model, parentKey, type) => `${model.id}:${parentKey}:g:${type}`;

function appendChildren(ul, model, ids, parentKey) {
  for (const g of siblingGroups(model, ids)) {
    ul.append(g.type ? groupNode(model, parentKey, g.type, g.ids) : treeNode(model, g.obj));
  }
}

function groupNode(model, parentKey, type, ids) {
  const key = groupKey(model, parentKey, type);
  const open = state.expanded.has(key);
  const toggle = () => {
    if (open) state.expanded.delete(key); else state.expanded.add(key);
    renderTree();
  };
  const li = h('li', { 'data-key': key, class: 'tree-group' });
  li.append(h('div', { class: 'tree-row', onclick: toggle },
    h('span', { class: 'twisty' + (open ? ' open' : '') }, icon('chevron-right', 12)),
    h('span', { class: 'swatch', style: `background:${styleFor(type).color}` }),
    h('span', { class: 'tlabel', title: `${ids.length} × ${type}` },
      icon(TYPE_ICON[type] || 'group', 12), type, h('span', { class: 'tcount' }, ids.length)),
  ));
  if (open) {
    const ul = h('ul');
    for (const i of ids) ul.append(treeNode(model, i));
    li.append(ul);
  }
  return li;
}

function treeNode(model, idx) {
  const o = model.objects[idx];
  const key = `${model.id}:${idx}`;
  const open = state.expanded.has(key);
  const sel = state.selection && state.selection.model === model && state.selection.obj === idx;
  const li = h('li', { 'data-key': key });
  const row = h('div', {
    class: 'tree-row' + (sel ? ' selected' : ''),
    onclick: () => select({ model, obj: idx }, { zoom: false, fromTree: true }),
    ondblclick: () => select({ model, obj: idx }, { zoom: true, fromTree: true }),
  },
  h('span', {
    class: 'twisty' + (o.children.length ? '' : ' leaf') + (open ? ' open' : ''),
    onclick: (e) => {
      e.stopPropagation();
      if (open) state.expanded.delete(key); else state.expanded.add(key);
      renderTree();
    },
  }, o.children.length ? icon('chevron-right', 12) : ''),
  h('span', { class: 'swatch', style: `background:${styleFor(o.type).color}` }),
  h('span', { class: 'tlabel', title: `${o.type}  ${o.id || ''}` },
    TYPE_ICON[o.type] && icon(TYPE_ICON[o.type], 12), objLabel(o)),
  h('span', { class: 'ttype' }, o.type),
  );
  li.append(row);
  if (open && o.children.length) {
    const ul = h('ul');
    appendChildren(ul, model, o.children, idx);
    li.append(ul);
  }
  return li;
}

function renderSearch(tree, q) {
  const ul = h('ul', { class: 'tree-root flat' });
  let n = 0;
  outer: for (const m of state.models) {
    for (const o of m.objects) {
      const hay = [o.id, o.name, o.type, ...o.attributes.map((a) => a.value),
        ...o.attributeGroups.flatMap((g) => g.attributes.map((a) => a.value))].join(' ').toLowerCase();
      if (!hay.includes(q)) continue;
      ul.append(h('li', {}, h('div', {
        class: 'tree-row' + (state.selection?.model === m && state.selection.obj === o.index ? ' selected' : ''),
        onclick: () => select({ model: m, obj: o.index }, { zoom: true, fromTree: true }),
      },
      h('span', { class: 'swatch', style: `background:${styleFor(o.type).color}` }),
      h('span', { class: 'tlabel' }, objLabel(o)),
      h('span', { class: 'ttype' }, o.type))));
      if (++n >= 300) break outer;
    }
  }
  tree.append(n ? ul : h('p', { class: 'muted small' }, 'No matches'));
  if (n >= 300) tree.append(h('p', { class: 'muted small' }, 'Showing first 300 matches'));
}

function revealInTree(model, idx) {
  // Open every ancestor and the type group (if any) the path runs through at each level.
  let c = idx;
  let p = model.objects[idx].parent;
  for (;;) {
    state.expanded.add(groupKey(model, p >= 0 ? p : 'root', model.objects[c].type));
    if (p < 0) break;
    state.expanded.add(`${model.id}:${p}`);
    c = p; p = model.objects[p].parent;
  }
  renderTree();
  const row = $('tree').querySelector(`li[data-key="${model.id}:${idx}"] > .tree-row`);
  row?.scrollIntoView({ block: 'nearest' });
}

// ---------------------------------------------------------------- selection

function descendants(model, idx, out = new Set()) {
  out.add(idx);
  for (const c of model.objects[idx].children) descendants(model, c, out);
  // Groups: include their members too.
  for (const ref of model.objects[idx].members) {
    const m = model.idMap.get(ref);
    if (m != null && !out.has(m)) descendants(model, m, out);
  }
  return out;
}

function highlightSelection(zoom) {
  const s = state.selection;
  if (!s) { viewer.clearHighlight(); return; }
  const box = viewer.highlight(s.model, descendants(s.model, s.obj));
  if (zoom && !box.isEmpty()) viewer.fitTo(box);
}

function select(sel, { zoom = false, fromTree = false } = {}) {
  state.selection = sel;
  highlightSelection(zoom);
  renderProps();
  renderStatus();
  if (sel && !fromTree && !$('search').value) revealInTree(sel.model, sel.obj);
  else renderTree();
}

function renderProps() {
  const div = $('props');
  div.replaceChildren();
  const s = state.selection;
  $('props-title').textContent = s || !state.models.length ? 'Properties' : 'Overview';
  if (!s) return renderOverview(div);
  const { model } = s;
  const o = model.objects[s.obj];
  const link = (idx) => h('a', {
    href: '#', onclick: (e) => { e.preventDefault(); select({ model, obj: idx }, { zoom: true }); },
  }, objLabel(model.objects[idx]), h('span', { class: 'muted small' }, ` ${model.objects[idx].type}`));

  div.append(h('div', { class: 'prop-head' },
    h('span', { class: 'swatch big', style: `background:${styleFor(o.type).color}` }),
    h('div', {}, h('div', { class: 'ptype' }, `${o.prefix ? o.prefix + ':' : ''}${o.type}`),
      h('div', { class: 'pname' }, o.name || o.id || '(unnamed)'))));

  div.append(h('div', { class: 'prop-actions' },
    h('button', { class: 'btn small', onclick: () => highlightSelection(true) }, 'Zoom to'),
    o.parent >= 0 && h('button', { class: 'btn small', onclick: () => select({ model, obj: o.parent }) }, 'Select parent'),
    h('button', { class: 'btn small', onclick: () => navigator.clipboard?.writeText(o.id || '') }, 'Copy id'),
  ));

  const rows = [
    ['gml:id', o.id || '–'],
    ['File', model.fileName],
    o.parent >= 0 && ['Parent', link(o.parent)],
    ['LODs', [...o.lods].sort().map((l) => LOD_LABELS[l] || l).join(', ') || '–'],
    ['Polygons', `${o.polygonCount} own · ${o.polygonCount + (o.descendantPolygons || 0)} total`],
    o.children.length && ['Children', String(o.children.length)],
  ].filter(Boolean);
  div.append(table('General', rows));

  if (o.attributes.length) div.append(table('Attributes', o.attributes.map((a) => [a.name, a.value])));
  // ADE data blocks, one table each; numbered when a type repeats, folded when there are many.
  const seen = new Map();
  const many = o.attributeGroups.length > 3;
  for (const g of o.attributeGroups) {
    const total = o.attributeGroups.filter((x) => x.title === g.title).length;
    const n = (seen.get(g.title) || 0) + 1;
    seen.set(g.title, n);
    const title = total > 1 ? `${g.title} ${n}` : g.title;
    div.append(table(title, g.attributes.length ? g.attributes.map((a) => [a.name, a.value]) : [['', '–']], !many));
  }

  const rel = [];
  if (o.groupParent) {
    const gp = model.idMap.get(o.groupParent);
    rel.push(['Group parent', gp != null ? link(gp) : o.groupParent]);
  }
  for (const ref of o.members) {
    const mi = model.idMap.get(ref);
    rel.push(['Member', mi != null ? link(mi) : ref]);
  }
  for (const gi of model.memberOf.get(o.index) || []) rel.push(['Member of', link(gi)]);
  if (rel.length) div.append(table('Relations', rel));

  if (s.poly != null) {
    const p = model.polygons[s.poly];
    div.append(table('Picked surface', [
      ['Polygon id', p.id || '–'],
      ['LOD', LOD_LABELS[p.lod] || p.lod],
      ['Area', `${p.area.toFixed(3)} m²`],
      s.point && ['Point', h('span', { class: 'mono' }, fmtPoint(s.point, model))],
    ].filter(Boolean)));
  }

  const kids = o.children.map((c) => model.objects[c]);
  if (kids.length) {
    const byType = new Map();
    for (const k of kids) byType.set(k.type, (byType.get(k.type) || 0) + 1);
    div.append(table('Child summary', [...byType].map(([t, n]) => [t, String(n)])));
  }
}

// Shown while nothing is selected: what each file contains, and the classes by polygon count.
function renderOverview(div) {
  if (!state.models.length) return;
  div.append(h('p', { class: 'muted props-hint' }, 'Click an object in the view or the tree to see its properties.'));
  const byClass = new Map();
  for (const m of state.models) {
    const b = viewer.modelLocalBox(m);
    const lods = [...new Set(m.buckets.map((k) => k.lod))].sort().map((l) => LOD_LABELS[l] || l);
    for (const k of m.buckets) byClass.set(k.category, (byClass.get(k.category) || 0) + k.polygonCount);
    const t = table(m.fileName, [
      ['Version', `CityGML ${m.version}`],
      ['CRS', m.geo ? `${m.srsName} (latitude / longitude, drawn in metres)` : m.srsName || 'not stated'],
      ['Objects', m.objects.length.toLocaleString()],
      ['Polygons', m.polygons.length.toLocaleString()],
      ['LODs', lods.join(', ') || '–'],
      ['Extent', `${(b.max.x - b.min.x).toFixed(1)} × ${(b.max.y - b.min.y).toFixed(1)} × ${(b.max.z - b.min.z).toFixed(1)} m`],
      m.storeys.length && ['Storeys', String(m.storeys.length)],
      ...appearanceRows(m),
    ].filter(Boolean));
    t.querySelector('summary').classList.add('file-title');
    div.append(t);
  }
  const classes = table(state.models.length > 1 ? 'Classes · polygons (all files)' : 'Classes · polygons',
    [...byClass].sort((a, b) => b[1] - a[1]).map(([c, n]) => [
      h('span', { class: 'class-cell', title: c },
        h('span', { class: 'swatch', style: `background:${styleFor(c).color}` }), h('span', { class: 'cname' }, c)),
      n.toLocaleString(),
    ]));
  classes.classList.add('classes');
  div.append(classes);
}

function appearanceRows(m) {
  const app = m.appearance;
  if (!app) return [];
  const images = new Map(); // image → loaded?
  for (const sd of app.surfaceData) {
    if (sd.type === 'texture') images.set(sd.image, images.get(sd.image) || sd.status === 'ok');
  }
  const materials = app.surfaceData.length - [...app.surfaceData].filter((sd) => sd.type === 'texture').length;
  const dropped = app.surfaceData.some((sd) => sd.status === 'dropped');
  const missing = dropped ? [] : [...images].filter(([, ok]) => !ok).map(([img]) => img);
  const plural = (n, w) => `${n.toLocaleString()} ${w}${n === 1 ? '' : 's'}`;
  return [
    ['Appearance', [
      images.size && plural(images.size, 'texture image'),
      materials && plural(materials, 'material'),
    ].filter(Boolean).join(' · ')],
    app.themes.length > 1 && ['Themes', app.themes.map((t) => t || '(no theme)').join(', ')],
    dropped && ['Textures', 'Switched off after the graphics card ran out of memory. Open the file again to load them.'],
    missing.length && ['Missing textures', h('span', { title: missing.join('\n') },
      `${missing.length.toLocaleString()} of ${images.size.toLocaleString()}. ${m.source.kind === 'file'
        ? 'Open the images together with the file, or drop its whole folder.' : 'Not found next to the sample.'}`)],
  ];
}

function table(title, rows, open = true) {
  return h('details', { class: 'ptable', open },
    h('summary', {}, title),
    h('table', {}, rows.map(([k, v]) => h('tr', {}, h('th', {}, k), h('td', {}, v)))));
}

// ---------------------------------------------------------------- clipping

function updateClipRange() {
  const range = $('clip-range');
  if (!state.models.length) {
    range.disabled = true; $('chk-clip').checked = false; viewer.setClip(false, 0);
    $('clip-value').textContent = '–';
    return;
  }
  // World-space Z range (accounts for side-by-side shifts).
  let min = Infinity, max = -Infinity;
  for (const m of state.models) {
    const b = viewer.modelLocalBox(m);
    min = Math.min(min, b.min.z + m.group.position.z);
    max = Math.max(max, b.max.z + m.group.position.z);
  }
  state.clipBase = min;
  range.min = (min - 0.01).toFixed(2);
  range.max = (max + 0.01).toFixed(2);
  range.disabled = !$('chk-clip').checked;
  if (+range.value > +range.max || +range.value < +range.min) range.value = range.max;
  applyClip();
}

function applyClip() {
  const on = $('chk-clip').checked && state.models.length > 0;
  const z = +$('clip-range').value;
  $('clip-range').disabled = !on;
  $('clip-value').textContent = !on ? '–'
    : state.sideBySide ? `+${(z - state.clipBase).toFixed(2)} m` : `Z ${(z + state.origin[2]).toFixed(2)} m`;
  viewer.setClip(on, z);
}

// ---------------------------------------------------------------- events

$('file-input').addEventListener('change', async (e) => {
  await loadFiles([...e.target.files].map((file) => ({ file, path: file.webkitRelativePath || file.name })));
  e.target.value = '';
});

// samples/ ships with the build. GMLs/ holds personal test files: listed in dev only, never bundled
// (the lazy glob sits in a branch the production build drops).
// A sample with textures sits in its own folder with its images, which ship with the build too.
const sampleEntries = Object.entries(
  import.meta.glob('/samples/**/*.{gml,xml}', { query: '?url', import: 'default', eager: true }),
).map(([path, url]) => [path, async () => url]);
const sampleImages = import.meta.glob('/samples/**/*.{png,jpg,jpeg,gif,webp}', { query: '?url', import: 'default', eager: true });
if (import.meta.env.DEV) {
  sampleEntries.push(...Object.entries(import.meta.glob('/GMLs/**/*.{gml,xml}', { query: '?url', import: 'default' })));
}
const sampleSelect = $('sample-select');
if (sampleEntries.length) {
  sampleSelect.hidden = false;
  for (const [path] of sampleEntries) {
    const label = path.startsWith('/GMLs/') ? path.slice(1) : path.replace(/^\/samples\//, '');
    sampleSelect.append(h('option', { value: path }, label));
  }
  sampleSelect.append(h('option', { value: '*' }, 'Load all'));
  $('btn-credits').hidden = false;
}

// Hand-picked samples offered as tiles on the empty screen.
const FEATURED = [
  { file: 'OGC-v3_FZK-Haus_LOD3_interior.gml', title: 'FZK-Haus', meta: 'LOD 3 · rooms & furniture' },
  { file: 'OGC-v3_Opera-Lyon_LOD2.gml', title: 'Opéra de Lyon', meta: 'LOD 2 · real building' },
  { file: 'citygml4j-v3_LOD2_Buildings.gml', title: '100 buildings', meta: 'LOD 2 · neighbourhood' },
  { file: 'OGC-v2_Appearance/OGC-v2_Appearance_Summer-Winter.gml', title: 'Textured house', meta: 'LOD 2 · summer / winter' },
];
const featured = FEATURED.map((f) => ({ ...f, entry: sampleEntries.find(([path]) => path === `/samples/${f.file}`) }))
  .filter((f) => f.entry);
if (featured.length) {
  $('featured').hidden = false;
  $('sample-tiles').append(...featured.map((f) => h('button', {
    class: 'sample-tile', title: f.file, onclick: () => loadSamples([f.entry]),
  }, h('span', { class: 'tile-title' }, f.title), h('span', { class: 'tile-meta' }, f.meta))));
}
$('empty-open').onclick = () => $('file-input').click();

// ?sample=<file name> opens a bundled sample directly, e.g. for demo links.
const linkedSample = new URLSearchParams(location.search).get('sample');
const linkedEntry = linkedSample && sampleEntries.find(([path]) => path === `/samples/${linkedSample}`);
if (linkedEntry) loadSamples([linkedEntry]);

// Sources & licences dialog, rendered from samples/SOURCES.md on first open.
const SAMPLE_LINKS = { 'LICENSE-Apache-2.0.txt': apacheLicenseUrl };
$('btn-credits').onclick = () => {
  const body = $('credits-body');
  if (!body.childElementCount) {
    // The dialog has its own title, so drop the file's top-level heading.
    body.append(renderMarkdown(sourcesMd.replace(/^﻿?#\s.*\n/, ''), (href) => SAMPLE_LINKS[href] || null));
  }
  $('credits').showModal();
};
$('credits').addEventListener('click', (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
sampleSelect.addEventListener('change', async () => {
  const v = sampleSelect.value;
  sampleSelect.value = '';
  if (!v) return;
  await loadSamples(v === '*' ? sampleEntries : sampleEntries.filter(([path]) => path === v));
});

async function loadSamples(list) {
  for (const [path, getUrl] of list) {
    const name = path.split('/').pop();
    showLoading(`Downloading ${name}…`);
    let text;
    try {
      const res = await fetch(await getUrl());
      if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`.trim());
      text = await res.text();
    } catch (err) {
      console.error(err);
      hideLoading();
      alert(`Could not download ${name}:\n${err.message}`);
      continue;
    }
    await loadText(text, name, { kind: 'sample', path });
  }
}

const vp = $('viewport');
let dragDepth = 0;
vp.addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; vp.classList.add('dragging'); });
vp.addEventListener('dragover', (e) => e.preventDefault());
vp.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; vp.classList.remove('dragging'); } });
vp.addEventListener('drop', async (e) => {
  e.preventDefault();
  dragDepth = 0;
  vp.classList.remove('dragging');
  await loadFiles(await droppedFiles(e.dataTransfer));
});

// Click (without dragging) picks; double-click zooms.
const canvas = viewer.renderer.domElement;
let down = null;
canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, button: e.button }; });
canvas.addEventListener('pointerup', (e) => {
  if (!down || down.button !== 0 || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return;
  const hit = viewer.pick(e.clientX, e.clientY);
  if (!hit) { select(null); return; }
  const obj = hit.bucket.triObject[hit.faceIndex];
  const poly = hit.bucket.triPolygon[hit.faceIndex];
  if (obj < 0) return;
  select({ model: hit.model, obj, poly, point: hit.point.clone() });
});
canvas.addEventListener('dblclick', () => { if (state.selection) highlightSelection(true); });

$('toggle-left').onclick = () => setPanel('left', !panelOpen('left'));
$('toggle-right').onclick = () => setPanel('right', !panelOpen('right'));
narrowQuery.addEventListener('change', syncPanelButtons);
syncPanelButtons();

$('btn-fit').onclick =() => viewer.fitTo(viewer.visibleBox());
$('chk-edges').onchange = (e) => viewer.setEdges(e.target.checked);
$('chk-tex').onchange = (e) => {
  state.textures = e.target.checked;
  state.texturesLost = false;
  applyAppearances();
  renderAppearanceControls();
};
$('theme-select').onchange = (e) => { state.theme = e.target.value; applyAppearances(); };
$('chk-xray').onchange = (e) => { viewer.setXray(e.target.checked); highlightSelection(false); };
$('storey-all').onclick = () => setStorey(null);
$('storey-up').onclick = () => stepStorey(1);
$('storey-down').onclick = () => stepStorey(-1);
$('chk-side').onchange =(e) => { state.sideBySide = e.target.checked; relayout(); };
$('chk-map').onchange = (e) => { state.basemap = e.target.checked; refreshBasemap(); renderStatus(); };
$('chk-clip').onchange = applyClip;
$('clip-range').oninput = applyClip;
$('search').addEventListener('input', () => renderTree());
$('btn-shot').onclick = () => {
  const a = h('a', { href: viewer.screenshot(basemapJob && MAP_CREDIT), download: 'citylens-view.png' });
  a.click();
};

window.addEventListener('keydown', (e) => {
  if (e.target.matches?.('input[type=search], input[type=text]') || $('credits').open) return;
  if (e.key === 'Escape') select(null);
  else if (e.key === 'f' || e.key === 'F') { if (state.selection) highlightSelection(true); }
  else if (e.key === 'Home') viewer.fitTo(viewer.visibleBox());
  else if (e.key === 'x' || e.key === 'X') $('chk-xray').click();
  else if (e.key === 'e' || e.key === 'E') $('chk-edges').click();
  else if ((e.key === 't' || e.key === 'T') && !$('tex-toggle').hidden) $('chk-tex').click();
  else if (e.key === 'PageUp') { e.preventDefault(); stepStorey(1); }
  else if (e.key === 'PageDown') { e.preventDefault(); stepStorey(-1); }
});

refreshAll();

// Handy for debugging from the console.
window.cityViewer = { viewer, state, loadText };
