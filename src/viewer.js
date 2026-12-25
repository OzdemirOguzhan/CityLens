// Three.js scene: owns renderer, camera, materials and the meshes built from parsed models.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { styleFor } from './colors.js';
import { packAtlas } from './atlas.js';

const SKY_TOP = '#d9e1e9';
const SKY_BOTTOM = '#f0f2f4';
const HORIZON = 0xe6ebf0; // between the two, since the far grid edge can sit anywhere on screen
// Textures are lit like the semantic colours; full white would wash them out under the scene's bright lights.
const TEXTURE_TINT = 0xd8d8d8;
const WRAP = { wrap: THREE.RepeatWrapping, mirror: THREE.MirroredRepeatWrapping };
const UV_SLACK = 0.002; // texture coordinates this far outside [0, 1] still count as inside (atlas packing)

/** Texture coordinates of a surface data as [0, 1] image coordinates (georeferenced ones come in pixels). */
function imageUV(sd, u, v) {
  return sd.pixelUV ? [u / sd.width, 1 - v / sd.height] : [u, v];
}

/** Soft vertical gradient used as the screen-space scene background. */
function skyTexture() {
  const c = document.createElement('canvas');
  c.width = 2;
  c.height = 256;
  const g = c.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 0, c.height);
  grad.addColorStop(0, SKY_TOP);
  grad.addColorStop(1, SKY_BOTTOM);
  g.fillStyle = grad;
  g.fillRect(0, 0, c.width, c.height);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class Viewer {
  constructor(container) {
    this.container = container;
    this.models = [];
    this.materials = new Map();
    this.edgeMaterial = new THREE.LineBasicMaterial({ color: 0x1d2228, transparent: true, opacity: 0.35, fog: false });
    this.clipPlane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0);
    this.clipEnabled = false;
    this.xray = false;
    this.showEdges = true;
    this.highlightGroup = new THREE.Group();

    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.localClippingEnabled = true;
    container.appendChild(this.renderer.domElement);
    // The browser drops the WebGL context when the GPU runs out of memory (or its driver resets). three.js rebuilds
    // its state when the context comes back; the app is told so it can let go of what can't be rebuilt (textures).
    this.renderer.domElement.addEventListener('webglcontextlost', () => this.onContextLost?.());
    this.renderer.domElement.addEventListener('webglcontextrestored', () => this.requestRender());

    this.scene = new THREE.Scene();
    this.scene.background = skyTexture();
    // Fog only touches the grid (model materials opt out), so the ground fades out instead of ending in a hard edge.
    this.scene.fog = new THREE.Fog(HORIZON, 1, 1000);
    this.gridHalf = 100;

    this.camera = new THREE.PerspectiveCamera(45, 1, 0.05, 100000);
    this.camera.up.set(0, 0, 1); // CityGML is Z-up
    this.camera.position.set(60, -80, 60);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.screenSpacePanning = true;
    this.controls.addEventListener('change', () => this.requestRender());

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x6b6357, 2.2));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(0.6, -0.8, 1.4);
    this.scene.add(sun);
    const fill = new THREE.DirectionalLight(0xffffff, 0.5);
    fill.position.set(-1, 0.7, 0.4);
    this.scene.add(fill);

    this.grid = new THREE.GridHelper(200, 40, 0xb8c0c8, 0xd2d8de);
    this.grid.rotation.x = Math.PI / 2;
    this.scene.add(this.grid);
    this.scene.add(this.highlightGroup);

    this.raycaster = new THREE.Raycaster();
    this._needsRender = true;

    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
    const loop = () => {
      requestAnimationFrame(loop);
      if (this._viewAnim) this._viewAnim(performance.now());
      if (this.controls.update() || this._needsRender) {
        this._needsRender = false;
        this.updateFog();
        this.renderer.render(this.scene, this.camera);
        this.onRender?.();
      }
    };
    loop();
  }

  requestRender() { this._needsRender = true; }

  /** Grid fades from the orbit target to its far edge, whatever the zoom. */
  updateFog() {
    const d = this.camera.position.distanceTo(this.controls.target);
    this.scene.fog.near = d;
    this.scene.fog.far = d + (this.basemap?.half ?? this.gridHalf);
  }

  resize() {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.requestRender();
  }

  /** Active clipping planes for a model: global section plane + the model's storey band. */
  planesFor(model) {
    const planes = [];
    if (this.clipEnabled) planes.push(this.clipPlane);
    if (model?.band) planes.push(...model.band.planes);
    return planes.length ? planes : null;
  }

  // Materials are per model so each model can carry its own storey clipping band.
  materialFor(model, category) {
    const key = model.id + '|' + category;
    let m = this.materials.get(key);
    if (!m) {
      const st = styleFor(category);
      m = new THREE.MeshLambertMaterial({
        color: new THREE.Color(st.color),
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
        fog: false,
      });
      m.userData.baseOpacity = st.opacity ?? 1;
      m.userData.model = model;
      this.materials.set(key, m);
      this.applyMaterialState(m);
    }
    return m;
  }

  /**
   * Material for one of a model's appearance surface data (texture or X3D material), per class: with wrap mode
   * 'none' a texture covers only its own image, and the surface shows its class colour around it.
   */
  surfaceMaterial(model, i, category) {
    const key = model.id + '|sd|' + i + '|' + category;
    let m = this.materials.get(key);
    if (!m) {
      const sd = model.appearance.surfaceData[i];
      m = new THREE.MeshLambertMaterial({
        color: sd.type === 'material' ? new THREE.Color().setRGB(...sd.color, THREE.SRGBColorSpace) : TEXTURE_TINT,
        map: sd.texture || null,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
        fog: false,
      });
      // transparency 1 would hide the surface altogether; exporters that write it (e.g. the FZK-Haus sample's roofs)
      // mean opacity, so it is read as opaque.
      const t = sd.type === 'material' && sd.transparency < 1 ? Math.max(sd.transparency, 0) : 0;
      m.userData.baseOpacity = 1 - t;
      m.userData.model = model;
      if (sd.texture && !WRAP[sd.wrap]) {
        const b = sd.border;
        const outside = sd.wrap === 'border' && b.length >= 3
          ? new THREE.Color().setRGB(b[0], b[1], b[2], THREE.SRGBColorSpace)
          : new THREE.Color(styleFor(category).color);
        m.onBeforeCompile = (shader) => {
          shader.uniforms.outsideColor = { value: outside };
          shader.fragmentShader = 'uniform vec3 outsideColor;\n' + shader.fragmentShader.replace('#include <map_fragment>', `
            #ifdef USE_MAP
              if (all(greaterThanEqual(vMapUv, vec2(0.0))) && all(lessThanEqual(vMapUv, vec2(1.0)))) {
                diffuseColor *= texture2D(map, vMapUv);
              } else {
                diffuseColor.rgb = outsideColor;
              }
            #endif`);
        };
        m.customProgramCacheKey = () => 'texture-clip';
      }
      this.materials.set(key, m);
      this.applyMaterialState(m);
    }
    return m;
  }

  /**
   * Lets go of a model's textures after the context was lost: atlas pages keep no copy of their pixels once uploaded,
   * and re-uploading everything could run the GPU out of memory again. Surface data are marked 'dropped'; materials
   * (X3DMaterial) stay. Call applyAppearance afterwards.
   */
  dropTextures(model) {
    for (const sd of model.appearance?.surfaceData || []) {
      if (sd.type !== 'texture' || !sd.texture) continue;
      sd.texture.dispose();
      sd.texture = null;
      delete sd.atlas;
      sd.status = 'dropped';
    }
    for (const t of model.atlasPages || []) t.dispose();
    model.atlasPages = [];
    for (const [key, m] of this.materials) {
      if (m.userData.model === model && m.map) { m.dispose(); this.materials.delete(key); }
    }
  }

  /** Material for one of a model's atlas pages. */
  atlasMaterial(model, page) {
    const key = model.id + '|atlas|' + page;
    let m = this.materials.get(key);
    if (!m) {
      m = new THREE.MeshLambertMaterial({
        color: TEXTURE_TINT,
        map: model.atlasPages[page],
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
        fog: false,
      });
      m.userData.baseOpacity = 1;
      m.userData.model = model;
      this.materials.set(key, m);
      this.applyMaterialState(m);
    }
    return m;
  }

  /** Decodes an image ({ file } or { url }) into an ImageBitmap with row 0 at the bottom, as textures want it. */
  async decodeImage(src) {
    let blob = src.file;
    if (!blob) {
      const res = await fetch(src.url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      blob = await res.blob();
    }
    return createImageBitmap(blob, { imageOrientation: 'flipY' });
  }

  _texture(image, wrap) {
    const t = image instanceof HTMLCanvasElement ? new THREE.CanvasTexture(image) : new THREE.Texture(image);
    t.flipY = false; // bitmaps come flipped already, atlas pages are laid out bottom row first
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = WRAP[wrap] || THREE.ClampToEdgeWrapping;
    t.anisotropy = Math.min(4, this.renderer.capabilities.getMaxAnisotropy());
    t.needsUpdate = true;
    return t;
  }

  /**
   * Turns the decoded images of a model's surface data (sd.bitmap, set by the loader) into textures. Images used
   * only inside their own bounds go onto shared atlas pages (sd.atlas); repeating or larger ones get a texture each.
   */
  buildTextures(model) {
    const sds = model.appearance?.surfaceData || [];
    const fresh = sds.filter((sd) => sd.bitmap && !sd.texture);
    if (!fresh.length) return;
    // Range of each surface data's texture coordinates over every theme.
    const lo = new Map(), hi = new Map();
    for (const b of model.buckets) {
      for (const a of b.app || []) {
        if (!a) continue;
        for (let t = 0; t < a.sd.length; t++) {
          const sd = sds[a.sd[t]];
          if (!sd?.bitmap || sd.texture) continue;
          let l = lo.get(sd) ?? Infinity, h = hi.get(sd) ?? -Infinity;
          for (let k = 0; k < 6; k += 2) {
            const [u, v] = imageUV(sd, a.uv[t * 6 + k], a.uv[t * 6 + k + 1]);
            l = Math.min(l, u, v);
            h = Math.max(h, u, v);
          }
          lo.set(sd, l); hi.set(sd, h);
        }
      }
    }
    const size = Math.min(4096, this.renderer.capabilities.maxTextureSize);
    const inAtlas = (sd) => lo.get(sd) >= -UV_SLACK && hi.get(sd) <= 1 + UV_SLACK
      && Math.max(sd.bitmap.width, sd.bitmap.height) <= size / 4;
    const atlased = fresh.filter(inAtlas);
    const bitmaps = [...new Set(atlased.map((sd) => sd.bitmap))];
    // A handful of photos isn't worth a page; draw calls only add up for many.
    if (bitmaps.length >= 8) {
      const { pages, tiles } = packAtlas(bitmaps, size);
      model.atlasPages ||= [];
      const first = model.atlasPages.length;
      for (const c of pages) {
        const t = this._texture(c, 'none');
        t.onUpdate = () => { c.width = c.height = 1; }; // the page lives on the GPU now
        model.atlasPages.push(t);
      }
      for (const sd of atlased) {
        const tile = tiles.get(sd.bitmap);
        sd.atlas = { ...tile, page: first + tile.page };
        sd.texture = model.atlasPages[sd.atlas.page];
      }
      for (const b of bitmaps) b.close();
    }
    const own = new Map(); // bitmap|wrap → texture
    for (const sd of fresh) {
      if (sd.texture) continue;
      const key = sd.wrap;
      if (!own.has(sd.bitmap)) own.set(sd.bitmap, new Map());
      const byWrap = own.get(sd.bitmap);
      if (!byWrap.has(key)) byWrap.set(key, this._texture(sd.bitmap, sd.wrap));
      sd.texture = byWrap.get(key);
    }
    for (const sd of fresh) delete sd.bitmap;
  }

  /**
   * Shows appearance theme `ti` of a model (-1: semantic colours only). Surface data without a loaded texture
   * (missing image) keep the semantic colour. The triangles of each bucket are regrouped by material through an
   * index buffer; bucket.perm maps a drawn triangle back to its original one (for picking).
   */
  applyAppearance(model, ti) {
    const sds = model.appearance?.surfaceData || [];
    const usable = (i) => i >= 0 && (sds[i].type === 'material' || !!sds[i].texture);
    for (const { mesh, bucket } of model.meshes) {
      const geom = mesh.geometry;
      const catMat = this.materialFor(model, bucket.category);
      const a = ti >= 0 ? bucket.app?.[ti] : null;
      geom.clearGroups();
      if (!a || !a.sd.some(usable)) {
        geom.setIndex(null);
        if (geom.attributes.uv) geom.deleteAttribute('uv');
        mesh.material = catMat;
        bucket.perm = null;
        continue;
      }
      // Group triangles by material: -1 no appearance (class colour), -2 - p atlas page p, else the surface data.
      const T = a.sd.length;
      const order = [];
      const byKey = new Map();
      for (let t = 0; t < T; t++) {
        const s = a.sd[t];
        const k = !usable(s) ? -1 : sds[s].atlas ? -2 - sds[s].atlas.page : s;
        if (!byKey.has(k)) { byKey.set(k, []); order.push(k); }
        byKey.get(k).push(t);
      }
      order.sort((x, y) => x - y);
      const index = new Uint32Array(T * 3);
      const perm = new Int32Array(T);
      const uv = new Float32Array(T * 6);
      const mats = [];
      let n = 0;
      for (const k of order) {
        const start = n;
        for (const t of byKey.get(k)) {
          perm[n] = t;
          const sd = k !== -1 ? sds[a.sd[t]] : null;
          const tile = sd?.atlas;
          for (let j = 0; j < 3; j++) {
            const v = t * 3 + j;
            index[n * 3 + j] = v;
            if (!sd) continue;
            let [x, y] = imageUV(sd, a.uv[v * 2], a.uv[v * 2 + 1]);
            if (tile) {
              x = tile.u0 + Math.min(Math.max(x, 0), 1) * tile.su;
              y = tile.v0 + Math.min(Math.max(y, 0), 1) * tile.sv;
            }
            uv[v * 2] = x;
            uv[v * 2 + 1] = y;
          }
          n++;
        }
        geom.addGroup(start * 3, (n - start) * 3, mats.length);
        mats.push(k === -1 ? catMat : k < -1 ? this.atlasMaterial(model, -2 - k) : this.surfaceMaterial(model, k, bucket.category));
      }
      geom.setIndex(new THREE.BufferAttribute(index, 1));
      geom.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      mesh.material = mats;
      bucket.perm = perm;
    }
    this.requestRender();
  }

  applyMaterialState(m) {
    const base = m.userData.baseOpacity;
    const opacity = this.xray ? Math.min(base, 0.18) : base;
    m.opacity = opacity;
    m.transparent = opacity < 1;
    m.depthWrite = opacity >= 1;
    m.clippingPlanes = this.planesFor(m.userData.model);
    m.needsUpdate = true;
  }

  refreshClipping() {
    for (const m of this.materials.values()) this.applyMaterialState(m);
    for (const model of this.models) {
      model.edgeMaterial.clippingPlanes = this.planesFor(model);
      model.edgeMaterial.needsUpdate = true;
    }
    for (const c of this.highlightGroup.children) {
      c.material.clippingPlanes = this.planesFor(c.userData.model);
      c.material.needsUpdate = true;
    }
    this.requestRender();
  }

  /** Restricts a model to the world-Z band [bottom, top]; pass null to clear. */
  setModelBand(model, bottom, top) {
    model.band = bottom == null ? null : {
      bottom,
      top,
      planes: [
        new THREE.Plane(new THREE.Vector3(0, 0, 1), -bottom),
        new THREE.Plane(new THREE.Vector3(0, 0, -1), top),
      ],
    };
    this.refreshClipping();
  }

  /** Builds meshes for a parsed model. `origin` is subtracted to keep float32 precision. */
  addModel(model, origin) {
    const group = new THREE.Group();
    group.name = model.fileName;
    model.group = group;
    model.meshes = [];
    model.band = null;
    model.edgeMaterial = this.edgeMaterial.clone();
    model.edgeMaterial.clippingPlanes = this.planesFor(model);
    for (const b of model.buckets) {
      const n = b.positions.length;
      const pos = new Float32Array(n);
      for (let i = 0; i < n; i += 3) {
        pos[i] = b.positions[i] - origin[0];
        pos[i + 1] = b.positions[i + 1] - origin[1];
        pos[i + 2] = b.positions[i + 2] - origin[2];
      }
      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geom.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(b.normals), 3));
      geom.computeBoundingBox();
      geom.computeBoundingSphere();
      const mesh = new THREE.Mesh(geom, this.materialFor(model, b.category));
      mesh.userData = { model, bucket: b };

      const e = new Float32Array(b.edges.length);
      for (let i = 0; i < e.length; i += 3) {
        e[i] = b.edges[i] - origin[0];
        e[i + 1] = b.edges[i + 1] - origin[1];
        e[i + 2] = b.edges[i + 2] - origin[2];
      }
      const lgeom = new THREE.BufferGeometry();
      lgeom.setAttribute('position', new THREE.BufferAttribute(e, 3));
      const lines = new THREE.LineSegments(lgeom, model.edgeMaterial);
      lines.visible = this.showEdges;

      // Positions are kept on the mesh; drop the large JS arrays.
      b.triObject = Int32Array.from(b.triObject);
      b.triPolygon = Int32Array.from(b.triPolygon);
      if (b.app) b.app = b.app.map((a) => a && { sd: Int32Array.from(a.sd), uv: Float32Array.from(a.uv) });
      b.positions = null;
      b.normals = null;
      b.edges = null;

      group.add(mesh, lines);
      model.meshes.push({ mesh, lines, bucket: b });
    }
    this.scene.add(group);
    this.models.push(model);
    this.requestRender();
  }

  removeModel(model) {
    this.scene.remove(model.group);
    for (const { mesh, lines } of model.meshes) {
      mesh.geometry.dispose();
      lines.geometry.dispose();
    }
    for (const [key, m] of this.materials) {
      if (m.userData.model === model) { m.dispose(); this.materials.delete(key); }
    }
    for (const sd of model.appearance?.surfaceData || []) sd.texture?.dispose();
    for (const t of model.atlasPages || []) t.dispose();
    model.edgeMaterial.dispose();
    this.models = this.models.filter((m) => m !== model);
    this.requestRender();
  }

  /** visibleFn(model, bucket) → boolean */
  updateVisibility(visibleFn) {
    for (const model of this.models) {
      for (const { mesh, lines, bucket } of model.meshes) {
        const v = visibleFn(model, bucket);
        mesh.visible = v;
        lines.visible = v && this.showEdges;
      }
    }
    this.requestRender();
  }

  setEdges(on) {
    this.showEdges = on;
    for (const model of this.models) for (const { mesh, lines } of model.meshes) lines.visible = on && mesh.visible;
    this.requestRender();
  }

  setXray(on) {
    this.xray = on;
    for (const model of this.models) model.edgeMaterial.opacity = on ? 0.2 : 0.35;
    for (const m of this.materials.values()) this.applyMaterialState(m);
    this.requestRender();
  }

  setClip(enabled, z) {
    this.clipEnabled = enabled;
    this.clipPlane.constant = z;
    this.refreshClipping();
  }

  setBackground(color) {
    this.scene.background = new THREE.Color(color);
    this.scene.fog.color.set(color);
    this.requestRender();
  }

  /** Local (origin-relative, unshifted) bounding box of all of a model's geometry. */
  modelLocalBox(model) {
    const box = new THREE.Box3();
    for (const { mesh } of model.meshes) box.union(mesh.geometry.boundingBox);
    return box;
  }

  /** Shifts a model in the scene (used for side-by-side layout). */
  setModelOffset(model, x, y, z = 0) {
    model.group.position.set(x, y, z);
    this.requestRender();
  }

  visibleBox() {
    const box = new THREE.Box3();
    for (const model of this.models) {
      for (const { mesh } of model.meshes) {
        if (mesh.visible && model.group.visible) {
          box.union(mesh.geometry.boundingBox.clone().translate(model.group.position));
        }
      }
    }
    if (box.isEmpty()) for (const model of this.models) box.expandByObject(model.group);
    return box;
  }

  updateGrid(box) {
    if (box.isEmpty()) return;
    const size = box.getSize(new THREE.Vector3());
    const extent = Math.max(size.x, size.y, 10) * 3;
    const step = Math.pow(10, Math.floor(Math.log10(extent / 10)));
    const divisions = Math.max(10, Math.round(extent / step));
    this.scene.remove(this.grid);
    this.grid.geometry.dispose();
    this.grid = new THREE.GridHelper(divisions * step, divisions, 0xb8c0c8, 0xd2d8de);
    this.grid.rotation.x = Math.PI / 2;
    this.gridHalf = (divisions * step) / 2;
    const c = box.getCenter(new THREE.Vector3());
    this.grid.position.set(c.x, c.y, box.min.z - 0.02);
    this.grid.visible = !this.basemap;
    this.scene.add(this.grid);
    this.requestRender();
  }

  /** Puts a map patch (see planBasemap) on the ground in place of the grid, centred on x, y at height z. */
  setBasemap({ half, positions, uvs, indices }, canvas, x, y, z) {
    this.clearBasemap();
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.setIndex(indices);
    const map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    // Drawn first and without depth, so floors lying on the ground never flicker against it. One-sided: the model can
    // still be looked at from below.
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ map, depthWrite: false }));
    mesh.renderOrder = -1;
    mesh.position.set(x, y, z);
    this.scene.add(mesh);
    this.basemap = { mesh, half };
    this.grid.visible = false;
    this.requestRender();
  }

  /** Call after drawing on the map's canvas. */
  updateBasemap() {
    if (!this.basemap) return;
    this.basemap.mesh.material.map.needsUpdate = true;
    this.requestRender();
  }

  clearBasemap() {
    if (!this.basemap) return;
    const { mesh } = this.basemap;
    this.scene.remove(mesh);
    mesh.geometry.dispose();
    mesh.material.map.dispose();
    mesh.material.dispose();
    this.basemap = null;
    this.grid.visible = true;
    this.requestRender();
  }

  /** Swings the camera around the orbit target to look from `dir` (world space), keeping the distance. */
  viewFrom(dir, duration = 350) {
    const target = this.controls.target;
    const offset = this.camera.position.clone().sub(target);
    const dist = offset.length();
    const from = offset.normalize();
    const to = dir.clone().normalize();
    // Straight up/down is degenerate for a Z-up orbit; nudge it so north stays at the top of the screen.
    if (Math.abs(to.z) > 0.9999) to.set(0, -1e-4 * Math.sign(to.z), Math.sign(to.z)).normalize();
    const turn = new THREE.Quaternion().setFromUnitVectors(from, to);
    const start = performance.now();
    this._viewAnim = (now) => {
      const t = Math.min(1, (now - start) / duration);
      const k = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2; // ease in-out
      const q = new THREE.Quaternion().slerpQuaternions(new THREE.Quaternion(), turn, k);
      this.camera.position.copy(target).addScaledVector(from.clone().applyQuaternion(q), dist);
      this.requestRender();
      if (t >= 1) this._viewAnim = null;
    };
    this.requestRender();
  }

  /** view: 'iso' | 'top' | 'front' | 'keep' */
  fitTo(box, view = 'keep') {
    if (box.isEmpty()) return;
    const center = box.getCenter(new THREE.Vector3());
    const radius = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 0.5);
    // fov is vertical; on a portrait screen (phone) the horizontal half-angle is the narrower one, so fit to that.
    const halfV = THREE.MathUtils.degToRad(this.camera.fov / 2);
    const halfFov = Math.min(halfV, Math.atan(Math.tan(halfV) * this.camera.aspect));
    const dist = radius / Math.sin(halfFov) * 1.05;
    let dir;
    if (view === 'top') dir = new THREE.Vector3(0, -0.0001, 1);
    else if (view === 'front') dir = new THREE.Vector3(0, -1, 0.15);
    else if (view === 'iso' || this.models.length === 0) dir = new THREE.Vector3(0.8, -1, 0.75);
    else dir = this.camera.position.clone().sub(this.controls.target);
    dir.normalize();
    this.controls.target.copy(center);
    this.camera.position.copy(center).addScaledVector(dir, dist);
    this.camera.near = Math.max(dist / 1000, 0.01);
    this.camera.far = dist * 100;
    this.camera.updateProjectionMatrix();
    this.controls.update();
    this.requestRender();
  }

  fitModel(model) {
    this.fitTo(new THREE.Box3().setFromObject(model.group));
  }

  /** Returns the nearest visible hit: { model, bucket, faceIndex, point } or null. */
  pick(clientX, clientY) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.camera);
    const targets = [];
    for (const model of this.models) {
      if (!model.group.visible) continue;
      for (const { mesh } of model.meshes) if (mesh.visible) targets.push(mesh);
    }
    const hits = this.raycaster.intersectObjects(targets, false);
    for (const h of hits) {
      if (this.clipEnabled && h.point.z > this.clipPlane.constant) continue;
      const { model, bucket } = h.object.userData;
      if (model.band && (h.point.z < model.band.bottom || h.point.z > model.band.top)) continue;
      // Report the point in the model's own (unshifted) frame.
      const faceIndex = bucket.perm ? bucket.perm[h.faceIndex] : h.faceIndex;
      return { model, bucket, faceIndex, point: h.point.clone().sub(model.group.position) };
    }
    return null;
  }

  clearHighlight() {
    for (const c of this.highlightGroup.children) {
      c.geometry.dispose();
      c.material.dispose();
    }
    this.highlightGroup.clear();
    this.requestRender();
  }

  /**
   * Highlights every triangle of `model` whose object index is in `objectSet`
   * (only in currently visible buckets unless `includeHidden`). Returns the bounding box.
   */
  highlight(model, objectSet, { includeHidden = false } = {}) {
    this.clearHighlight();
    const out = [];
    const box = new THREE.Box3();
    for (const { mesh, bucket } of model.meshes) {
      if (!includeHidden && !mesh.visible) continue;
      const src = mesh.geometry.attributes.position.array;
      const to = bucket.triObject;
      for (let t = 0; t < to.length; t++) {
        if (!objectSet.has(to[t])) continue;
        for (let k = 0; k < 9; k++) out.push(src[t * 9 + k]);
      }
    }
    if (!out.length) { this.requestRender(); return box; }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(out), 3));
    geom.computeBoundingBox();
    box.copy(geom.boundingBox);
    const mat = new THREE.MeshBasicMaterial({
      color: 0xe040fb, // matches --sel; no semantic class colour is magenta
      transparent: true,
      opacity: 0.55,
      side: THREE.DoubleSide,
      depthTest: !this.xray,
      depthWrite: false,
      fog: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      clippingPlanes: this.planesFor(model),
    });
    const mesh = new THREE.Mesh(geom, mat);
    mesh.userData.model = model;
    mesh.renderOrder = 10;
    mesh.position.copy(model.group.position);
    this.highlightGroup.add(mesh);
    this.requestRender();
    return box.translate(model.group.position);
  }

  /** PNG data URL of the view; `credit` is written in the corner (the map's licence asks for it). */
  screenshot(credit = null) {
    this.renderer.render(this.scene, this.camera);
    const view = this.renderer.domElement;
    if (!credit) return view.toDataURL('image/png');
    const c = document.createElement('canvas');
    c.width = view.width;
    c.height = view.height;
    const g = c.getContext('2d');
    g.drawImage(view, 0, 0);
    const px = this.renderer.getPixelRatio();
    g.font = `${12 * px}px system-ui, sans-serif`;
    const w = g.measureText(credit).width + 12 * px, h = 20 * px;
    g.fillStyle = 'rgba(255, 255, 255, 0.8)';
    g.fillRect(c.width - w, c.height - h, w, h);
    g.fillStyle = '#222';
    g.textBaseline = 'middle';
    g.fillText(credit, c.width - w + 6 * px, c.height - h / 2);
    return c.toDataURL('image/png');
  }
}
