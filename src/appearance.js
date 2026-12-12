// CityGML appearance (1.0 / 2.0 / 3.0): textures and X3D materials, grouped by theme.
// readAppearances() reads every Appearance in the document up front, so the geometry walk can ask, per polygon,
// which texture or material a theme gives it and compute the polygon's texture coordinates.

const XLINK = 'http://www.w3.org/1999/xlink';

const text = (el) => (el?.textContent || '').trim();
const nums = (el) => text(el).split(/\s+/).filter(Boolean).map(Number);
/** '#id', 'file.gml#id' or 'id' → 'id'. */
const refId = (s) => (s || '').trim().replace(/^.*#/, '') || null;

/**
 * Returns null when the document has no appearance, else
 * { themes: string[], surfaceData: object[], targetIds: Set<string>, lookup(themeIdx, ids, ringIds) }.
 * `byId` resolves gml:ids (for xlinked surface data and texture parameterisations).
 */
export function readAppearances(doc, byId) {
  const appearances = [...doc.getElementsByTagNameNS('*', 'Appearance')]
    .filter((el) => /appearance/i.test(el.namespaceURI || ''));
  if (!appearances.length) return null;

  const deref = (prop) => prop.firstElementChild
    || (prop.getAttributeNS(XLINK, 'href') ? byId(refId(prop.getAttributeNS(XLINK, 'href'))) : null);

  const surfaceData = [];
  const sdIndex = new Map(); // element → index (surface data shared between themes via xlink is read once)
  const themeNames = [];
  const themes = []; // per theme: Map(target gml:id → [{ sd, param }])
  const targetIds = new Set();

  for (const app of appearances) {
    let theme = '';
    const members = [];
    for (const c of app.children) {
      if (c.localName === 'theme') theme = text(c);
      else if (c.localName === 'surfaceDataMember' || c.localName === 'surfaceData') {
        const el = deref(c);
        if (el) members.push(el);
      }
    }
    let ti = themeNames.indexOf(theme);
    if (ti < 0) { ti = themeNames.length; themeNames.push(theme); themes.push(new Map()); }
    const targets = themes[ti];
    for (const el of members) {
      let i = sdIndex.get(el);
      if (i == null) {
        const sd = readSurfaceData(el, deref);
        if (!sd) continue;
        i = surfaceData.length;
        surfaceData.push(sd);
        sdIndex.set(el, i);
      }
      for (const { id, param } of surfaceData[i].targets) {
        if (!targets.has(id)) targets.set(id, []);
        if (!targets.get(id).some((t) => t.sd === i)) targets.get(id).push({ sd: i, param });
        targetIds.add(id);
      }
    }
  }
  if (!surfaceData.length) return null;
  for (const sd of surfaceData) delete sd.targets;

  /**
   * What theme `ti` gives a polygon. `ids` are the polygon's gml:id and those of the surfaces around it, innermost
   * first; `ringIds` its rings' gml:ids (TexCoordList is keyed by ring). A texture wins over a material; the innermost
   * target wins over an enclosing one. Returns { tex: { sd, param } | null, mat: sd index | -1 }.
   */
  function lookup(ti, ids, ringIds) {
    const targets = themes[ti];
    let tex = null, mat = -1;
    for (const id of ids) {
      const list = id && targets.get(id);
      if (!list) continue;
      for (const t of list) {
        const sd = surfaceData[t.sd];
        if (sd.type === 'material') { if (mat < 0) mat = t.sd; continue; }
        if (tex) continue;
        // A coordinate list only covers the rings it names.
        if (t.param?.kind === 'list' && !t.param.rings.has(ringIds[0])) continue;
        tex = t;
      }
      if (tex) break;
    }
    return { tex, mat };
  }

  return { themes: themeNames, surfaceData, targetIds, lookup };
}

function readSurfaceData(el, deref) {
  const ln = el.localName;
  const props = {};
  const targets = [];
  for (const c of el.children) {
    const n = c.localName;
    if (n === 'target') {
      // 2.0: <target uri="#poly"><TexCoordList/></target>; X3DMaterial / GeoreferencedTexture: <target>#poly</target>
      const uri = c.getAttribute('uri');
      if (uri) targets.push({ id: refId(uri), param: readParam(deref(c)) });
      else if (text(c)) targets.push({ id: refId(text(c)), param: null });
    } else if (n === 'textureParameterization') {
      // 3.0: <textureParameterization><TextureAssociation><target/><textureParameterization><TexCoordList/>…
      const assoc = deref(c);
      if (!assoc) continue;
      let id = null, param = null;
      for (const a of assoc.children) {
        if (a.localName === 'target') id = refId(text(a) || a.getAttributeNS(XLINK, 'href'));
        else if (a.localName === 'textureParameterization') param = readParam(deref(a));
      }
      if (id) targets.push({ id, param });
    } else {
      props[n] = c;
    }
  }

  if (ln === 'X3DMaterial') {
    const d = nums(props.diffuseColor);
    return {
      type: 'material',
      color: d.length >= 3 ? d.slice(0, 3) : [0.8, 0.8, 0.8],
      transparency: Number(text(props.transparency)) || 0,
      targets,
    };
  }
  if (ln !== 'ParameterizedTexture' && ln !== 'GeoreferencedTexture') return null;
  const sd = {
    type: 'texture',
    image: text(props.imageURI),
    mimeType: text(props.mimeType) || null,
    wrap: text(props.wrapMode) || 'none',
    border: nums(props.borderColor), // RGBA, for wrapMode 'border'
    targets,
  };
  if (!sd.image) return null;
  if (ln === 'GeoreferencedTexture') {
    // referencePoint is the centre of the upper-left pixel; orientation maps (column, row) to world (x, y).
    const pos = props.referencePoint?.getElementsByTagNameNS('*', 'pos')[0];
    const ref = nums(pos);
    const o = nums(props.orientation);
    const det = o[0] * o[3] - o[1] * o[2];
    // Without both (the image's world file holds them instead) there is nothing to place it with.
    if (ref.length < 2 || o.length < 4 || !det) return null;
    sd.georef = { ref, inv: [o[3] / det, -o[1] / det, -o[2] / det, o[0] / det] };
    sd.pixelUV = true; // coordinates are pixels until the image's size is known
    for (const t of targets) t.param = { kind: 'geo' };
  }
  return sd;
}

function readParam(el) {
  if (!el) return null;
  if (el.localName === 'TexCoordGen') {
    let m = null;
    for (const c of el.children) if (c.localName === 'worldToTexture') m = nums(c);
    return m?.length >= 12 && m.every(Number.isFinite) ? { kind: 'gen', m } : null;
  }
  if (el.localName !== 'TexCoordList') return null;
  const rings = new Map();
  const pending = []; // 3.0 lists coordinates and rings as sibling sequences, paired by order
  const ringRefs = [];
  for (const c of el.children) {
    if (c.localName === 'textureCoordinates') {
      const coords = nums(c);
      const ring = c.getAttribute('ring');
      if (ring) rings.set(refId(ring), coords);
      else pending.push(coords);
    } else if (c.localName === 'ring') {
      ringRefs.push(refId(text(c) || c.getAttributeNS(XLINK, 'href')));
    }
  }
  pending.forEach((coords, i) => { if (ringRefs[i]) rings.set(ringRefs[i], coords); });
  return { kind: 'list', rings };
}

/**
 * Texture coordinates for a polygon's vertices (rings concatenated, closing points removed, as triangulate() lays them
 * out), or null when the parameterisation doesn't cover the polygon. Georeferenced textures give pixel coordinates.
 */
export function polygonUVs(tex, sd, rings, ringIds) {
  const { param } = tex;
  const out = [];
  if (param?.kind === 'list') {
    rings.forEach((r, ri) => {
      const c = param.rings.get(ringIds[ri]);
      for (let i = 0; i < r.length / 3; i++) {
        const u = c?.[i * 2], v = c?.[i * 2 + 1];
        out.push(Number.isFinite(u) ? u : 0, Number.isFinite(v) ? v : 0);
      }
    });
    return out;
  }
  if (param?.kind === 'gen') {
    const m = param.m;
    for (const r of rings) {
      for (let i = 0; i < r.length; i += 3) {
        const x = r[i], y = r[i + 1], z = r[i + 2];
        const s = m[0] * x + m[1] * y + m[2] * z + m[3];
        const t = m[4] * x + m[5] * y + m[6] * z + m[7];
        const q = m[8] * x + m[9] * y + m[10] * z + m[11] || 1;
        out.push(s / q, t / q);
      }
    }
    return out;
  }
  if (param?.kind === 'geo') {
    const { ref, inv } = sd.georef;
    for (const r of rings) {
      for (let i = 0; i < r.length; i += 3) {
        const dx = r[i] - ref[0], dy = r[i + 1] - ref[1];
        // +0.5: the reference point is a pixel centre, the image edge half a pixel further out.
        out.push(inv[0] * dx + inv[1] * dy + 0.5, inv[2] * dx + inv[3] * dy + 0.5);
      }
    }
    return out;
  }
  return null;
}
