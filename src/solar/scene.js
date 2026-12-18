// Three.js scene for the FZK-Haus sunlight page: the house in a plain model-maker palette, one directional
// sun light driven by src/sun.js, the day's sun path, and preset views that cut the house open per floor.
// Independent of src/viewer.js on purpose: the viewer stays as it is.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { SkyDome } from './sky.js';
import { LightShafts } from './shafts.js';
import { installFog, fogRange } from './fog.js';

installFog(); // before any material is compiled
import { computeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh';

// Light, neutral colours so light and (later) shadow read clearly. Keys are CityGML class names.
const PALETTE = {
  WallSurface: 0xece7de,
  InteriorWallSurface: 0xf2efe9,
  CeilingSurface: 0xf4f2ee,
  FloorSurface: 0xd8c7a8,
  GroundSurface: 0xcfc8bb,
  RoofSurface: 0xb4583d,
  DoorSurface: 0x8b6b50,
  BuildingInstallation: 0xd9d4cb,
  BuildingFurniture: 0xc6c1b8,
};
const DEFAULT_COLOR = 0xe2ddd4;
const HIDDEN = new Set(['ClosureSurface']); // virtual surfaces that close open room boundaries
const NO_EDGES = new Set(['BuildingFurniture', 'BuildingInstallation']); // dense meshes: edges would be noise

const DAY_SKY = new THREE.Color(0xb7cfe4); // before the first sun: the dome (sky.js) paints the sky from then on
const HEMI_SKY = new THREE.Color(0xe3ecf6); // ambient light from above, tinted a little by the sky's colour
const LAWN = 0xb6d18e;
const PAVING = 0xbdb7ad;
const SUN_WARM = new THREE.Color(0xffc48a);
const SUN_NOON = new THREE.Color(0xfff3e2);
const FOV = 40; // degrees, vertical: the overview cameras
const EYE_FOV = 68; // standing in a room

const smoothstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const easeInOut = (t) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

export class SolarScene {
  constructor(container) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.localClippingEnabled = true;
    // Shadows: PCF with a small filter radius gives the slightly soft edge of real sun shadows. The map is only
    // redrawn when the sun or the geometry changes, not when the camera moves.
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    container.prepend(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = DAY_SKY.clone();
    this.scene.fog = new THREE.Fog(DAY_SKY.clone(), 100, 200); // fog.js: melts the lawn's edge; set in setFogRange

    this.camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 2000);
    this.camera.up.set(0, 0, 1); // CityGML and this scene are Z-up: x = east, y = north
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.maxPolarAngle = Math.PI / 2 - 0.03; // stay above the ground
    this.controls.addEventListener('change', () => this.requestRender());
    this.controls.addEventListener('start', () => { // a drag stops a camera move where it is
      if (!this._camAnim) return;
      this._camAnim = null;
      this._camDone?.();
    });

    this.hemi = new THREE.HemisphereLight(0xe3ecf6, 0x8c8172, 0.9);
    this.sun = new THREE.DirectionalLight(SUN_NOON, 2.4);
    this.sun.castShadow = true;
    const mapSize = Math.min(4096, this.renderer.capabilities.maxTextureSize);
    this.sun.shadow.mapSize.set(mapSize, mapSize);
    this.sun.shadow.radius = 3; // filter radius in texels: ~1–3 cm at this house's scale
    this.sun.shadow.bias = -0.0002;
    this.sun.shadow.normalBias = 0.02;
    this.sun.shadow.camera.up.set(0, 0, 1);
    this.sky = new SkyDome();
    this.overcast = false; // daylight map shown: overcast sky, no direct sun
    this.scene.add(this.hemi, this.sun, this.sun.target, this.sky.mesh);
    this.interior = false; // floor views: less ambient light so sun patches stand out

    // One section plane for every model material: keeps z <= constant. "Off" is a constant far above the house.
    this.clipPlane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 1e6);
    this.modelGroup = new THREE.Group();
    this.pathGroup = new THREE.Group();
    this.contextGroup = new THREE.Group(); // neighbouring buildings
    this.contextCorners = []; // their corners, for the shadow camera
    this.scene.add(this.modelGroup, this.pathGroup, this.contextGroup);
    this.shafts = new LightShafts(this.clipPlane);
    this.shaftsOn = true;
    this.scene.add(this.shafts.mesh);
    this.meshes = new Map(); // class name → objects drawn for it

    this.onFrame = null; // (now) => void, called every animation frame (playback)
    this.onCameraChange = null; // () => void, after a render that moved the camera
    this._needsRender = true;
    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
    const loop = (now) => {
      requestAnimationFrame(loop);
      if (this.onFrame) this.onFrame(now);
      if (this._camAnim) this._camAnim(now);
      if (this.controls.update() || this._needsRender) {
        this._needsRender = false;
        this.renderer.render(this.scene, this.camera);
        if (this.onCameraChange) this.onCameraChange();
      }
    };
    requestAnimationFrame(loop);
  }

  requestRender() { this._needsRender = true; }

  resize() {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.requestRender();
  }

  /** Builds the house from a parseCityGML() result. Coordinates are shifted so (0,0,0) is the base centre. */
  setModel(model) {
    const { min, max } = model.bbox;
    this.origin = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, min[2]];
    const o = this.origin;
    this.size = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
    this.center = new THREE.Vector3(0, 0, this.size[2] / 2);
    this.radius = Math.hypot(...this.size) / 2;
    const [hx, hy, hz] = [this.size[0] / 2, this.size[1] / 2, this.size[2]];
    this.corners = [];
    for (const x of [-hx, hx]) for (const y of [-hy, hy]) for (const z of [0, hz]) this.corners.push(new THREE.Vector3(x, y, z));

    const edgeMaterial = new THREE.LineBasicMaterial({ color: 0x3a3f45, transparent: true, opacity: 0.28,
      clippingPlanes: [this.clipPlane] });
    for (const b of model.buckets) {
      if (HIDDEN.has(b.category) || !b.positions.length) continue;
      const pos = new Float32Array(b.positions.length);
      for (let i = 0; i < pos.length; i += 3) {
        pos[i] = b.positions[i] - o[0]; pos[i + 1] = b.positions[i + 1] - o[1]; pos[i + 2] = b.positions[i + 2] - o[2];
      }
      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geom.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(b.normals), 3));
      const glass = b.category === 'WindowSurface';
      const material = new THREE.MeshLambertMaterial({
        color: glass ? 0xa9d3ee : (PALETTE[b.category] ?? DEFAULT_COLOR),
        side: THREE.DoubleSide, // CityGML winding is not reliable across files; light both faces
        transparent: glass, opacity: glass ? 0.25 : 1, depthWrite: !glass,
        clippingPlanes: [this.clipPlane],
        polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1, // edges sit on top
      });
      const mesh = new THREE.Mesh(geom, material);
      mesh.userData.category = b.category;
      // Everything physical casts shadows except the glass: that is how light gets in. The section plane does not
      // apply to shadows (material.clipShadows is false), so the cut-away roof and slabs still shade the rooms.
      mesh.castShadow = !glass;
      mesh.receiveShadow = !glass;
      const objects = [mesh];
      if (!NO_EDGES.has(b.category) && b.edges.length) {
        const e = new Float32Array(b.edges.length);
        for (let i = 0; i < e.length; i += 3) {
          e[i] = b.edges[i] - o[0]; e[i + 1] = b.edges[i + 1] - o[1]; e[i + 2] = b.edges[i + 2] - o[2];
        }
        const lg = new THREE.BufferGeometry();
        lg.setAttribute('position', new THREE.BufferAttribute(e, 3));
        objects.push(new THREE.LineSegments(lg, edgeMaterial));
      }
      for (const obj of objects) this.modelGroup.add(obj);
      this.meshes.set(b.category, [...(this.meshes.get(b.category) || []), ...objects]);
    }

    // Floor levels (local z) of the rooms, lowest first: used by the per-floor views.
    const levels = new Set();
    for (const p of model.polygons) {
      if (p.object >= 0 && model.objects[p.object].type === 'FloorSurface') levels.add(Math.round((p.zMin - o[2]) * 100) / 100);
    }
    this.floorLevels = [...levels].sort((a, b) => a - b);
    // Section height per floor: just above the tops of that floor's windows, so whole openings show, but under
    // the floor above (its ceiling slab). Without windows: 2 m above the floor.
    const windowTops = model.polygons.filter((p) => p.object >= 0 && model.objects[p.object].type === 'WindowSurface')
      .map((p) => p.zMax - o[2]);
    this.cutLevels = this.floorLevels.map((floor, i) => {
      const next = this.floorLevels[i + 1] ?? Infinity;
      const tops = windowTops.filter((z) => z > floor && z < next);
      const cut = tops.length ? Math.max(...tops) + 0.25 : floor + 2;
      return Math.min(cut, next - 0.3);
    });

    // Lawn fading into the sky, and a paved strip around the house so the walls stand apart from the ground.
    const lawn = new THREE.Mesh(new THREE.CircleGeometry(this.radius * 12, 128), new THREE.MeshLambertMaterial({ color: LAWN }));
    lawn.position.z = -0.04;
    lawn.receiveShadow = true;
    const paving = new THREE.Mesh(new THREE.PlaneGeometry(this.size[0] + 2.4, this.size[1] + 2.4),
      new THREE.MeshLambertMaterial({ color: PAVING }));
    paving.position.z = -0.02; // just under the house's ground surface
    paving.receiveShadow = true;
    this.scene.add(lawn, paving);
    this.setFogRange();

    this.pathRadius = this.radius * 2.6;
    const ring = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(
      Array.from({ length: 128 }, (_, i) => { const a = (i / 128) * Math.PI * 2; return new THREE.Vector3(Math.cos(a) * this.pathRadius, Math.sin(a) * this.pathRadius, 0.01); })),
      new THREE.LineBasicMaterial({ color: 0x7d8790, transparent: true, opacity: 0.5 }));
    const northTick = new THREE.Line(new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, this.pathRadius * 0.9, 0.01), new THREE.Vector3(0, this.pathRadius * 1.1, 0.01)]),
    new THREE.LineBasicMaterial({ color: 0xe07a5f }));
    this.pathGroup.add(ring, northTick);
    this.pathLine = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xf5b942 }));
    this.sunMarker = new SunDisc(this.radius);
    this.pathGroup.add(this.pathLine, this.sunMarker.group);
    this.requestRender();
  }

  /**
   * Surroundings (context.js surroundingsParts): one mesh per part, coloured per triangle. Parts that block the
   * rays also cast shadows; ground and painted windows only receive them. Not cut by the section plane.
   */
  setSurroundings(parts) {
    for (const o of this.contextGroup.children) { o.geometry.dispose(); o.material.dispose(); }
    this.contextGroup.clear();
    const corners = new Map();
    const c = new THREE.Color();
    for (const part of parts) {
      if (!part.positions.length) continue;
      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.BufferAttribute(part.positions, 3));
      geom.computeVertexNormals();
      const colors = new Float32Array(part.positions.length);
      part.colors.forEach((hex, t) => { c.setHex(hex); for (let k = 0; k < 3; k++) c.toArray(colors, 9 * t + 3 * k); });
      geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      // Painted windows are pulled towards the camera, solids pushed back under their edge lines; the ground gets
      // no offset (at grazing angles it would sink under the lawn).
      const offset = part.name === 'ground' ? null : part.name === 'details' ? [-1, -4] : [1, 1];
      const mesh = new THREE.Mesh(geom, new THREE.MeshLambertMaterial({
        vertexColors: true, side: THREE.DoubleSide, polygonOffset: !!offset,
        polygonOffsetFactor: offset?.[0] ?? 0, polygonOffsetUnits: offset?.[1] ?? 0,
      }));
      mesh.castShadow = part.blocks;
      mesh.receiveShadow = true;
      this.contextGroup.add(mesh);
      if (part.edges) {
        this.contextGroup.add(new THREE.LineSegments(new THREE.EdgesGeometry(geom, 20),
          new THREE.LineBasicMaterial({ color: 0x3a3f45, transparent: true, opacity: 0.22 })));
      }
      if (part.blocks) {
        const p = part.positions;
        for (let i = 0; i < p.length; i += 3) {
          if (p[i + 2] <= 0.5) continue;
          const key = `${p[i].toFixed(1)},${p[i + 1].toFixed(1)},${p[i + 2].toFixed(1)}`;
          if (!corners.has(key)) corners.set(key, new THREE.Vector3(p[i], p[i + 1], p[i + 2]));
        }
      }
    }
    this.contextCorners = [...corners.values()];
    this.setFogRange();
    if (this.sun.visible) this.fitShadow(this.sun.position.clone().sub(this.center).normalize());
    this.renderer.shadowMap.needsUpdate = true;
    this.requestRender();
  }

  /** Horizon fog (fog.js) from just past the farthest neighbour to the lawn's edge. */
  setFogRange() {
    const reach = Math.max(0, ...this.contextCorners.map((c) => Math.hypot(c.x, c.y)));
    const { near, far } = fogRange(this.radius, reach);
    this.scene.fog.near = near;
    this.scene.fog.far = far;
    this.requestRender();
  }

  setFurnitureVisible(visible) {
    for (const obj of this.meshes.get('BuildingFurniture') || []) obj.visible = visible; // hidden: no shadow either
    if (this.sunState) this.setSun(this.sunState); // the light shafts stop at the furniture
    this.renderer.shadowMap.needsUpdate = true;
    this.requestRender();
  }

  setPathVisible(visible) {
    this.pathGroup.visible = visible;
    this.requestRender();
  }

  /** Sun from sunPosition(): light direction, strength and colour, sky colour, marker on the path. */
  setSun({ vector, altitude }) {
    this.sunState = { vector, altitude };
    const dir = new THREE.Vector3(...vector);
    const day = smoothstep(-6, 4, altitude); // civil twilight → day
    this.sun.visible = altitude > 0 && !this.overcast;
    this.shafts.update(vector, this.sun.visible && this.shaftsOn && this.interior, (p, d) => this.reach(p, d), (pts) => this.sunlit(pts, vector));
    this.sun.intensity = 2.6 * smoothstep(0, 8, altitude);
    this.sun.color.copy(SUN_WARM).lerp(SUN_NOON, smoothstep(2, 20, altitude));
    // Far out, so the shadow camera (placed here) has every caster in front of it, neighbours included.
    this.sun.position.copy(dir).multiplyScalar(this.radius * 15).add(this.center);
    this.sun.target.position.copy(this.center);
    if (altitude > 0) this.fitShadow(dir);
    this.day = day;
    this.updateSky();
    if (this.sunMarker) {
      this.sunMarker.group.position.copy(dir).multiplyScalar(this.pathRadius);
      this.sunMarker.update(altitude, this.overcast);
    }
    this.requestRender();
  }

  /**
   * Sky dome, fog and ambient light for the current sun. The fog takes the horizon's colour, so the lawn's edge
   * melts into the sky; the ambient light takes a little of the sky's hue (blue at dusk, warm at golden hour).
   */
  updateSky() {
    if (!this.sunState) return;
    const { vector, altitude } = this.sunState;
    this.sky.update(vector, altitude, this.overcast);
    this.scene.background.copy(this.sky.horizon);
    this.scene.fog.color.copy(this.sky.horizon);
    const tint = this.sky.zenith.clone().lerp(this.sky.horizon, 0.5);
    tint.multiplyScalar(1 / Math.max(tint.r, tint.g, tint.b, 1e-3)); // hue only, not brightness
    this.hemi.color.copy(HEMI_SKY).lerp(tint, this.overcast ? 0.1 : 0.3);
    this.updateAmbient();
  }

  /** Overcast look while the daylight map (an overcast-sky measure) is shown: grey sky, no sun, no shadows. */
  setOvercast(on) {
    if (this.overcast === on) return;
    this.overcast = on;
    if (this.sunState) this.setSun(this.sunState);
  }

  /** Ambient (sky) light: lower in the floor views, where real rooms are much darker than outside. */
  updateAmbient() {
    const day = this.day ?? 1;
    this.hemi.intensity = this.interior ? 0.2 + 0.45 * day : 0.25 + 0.6 * day;
    if (this.overcast) this.hemi.intensity *= 1.35; // all the light comes from the sky
    this.requestRender();
  }

  /**
   * Fits the sun's orthographic shadow camera around the house and the shadow it throws on the ground (cut off
   * at a few house sizes for a very low sun), so the map's resolution is spent where shadows can fall.
   */
  fitShadow(dir) {
    const cam = this.sun.shadow.camera;
    cam.position.copy(this.sun.position);
    cam.lookAt(this.sun.target.position);
    cam.updateMatrixWorld();
    const reach = this.radius * 5;
    const pts = [...this.corners, ...this.contextCorners];
    for (const c of [...this.corners, ...this.contextCorners]) {
      if (c.z <= 0) continue;
      const g = c.clone().addScaledVector(dir, -c.z / Math.max(dir.z, 1e-3)); // where this corner's shadow lands
      const h = Math.hypot(g.x, g.y);
      if (h > reach) g.multiplyScalar(reach / h);
      pts.push(g.setZ(0));
    }
    const box = new THREE.Box3();
    for (const p of pts) box.expandByPoint(p.clone().applyMatrix4(cam.matrixWorldInverse));
    const pad = 0.5;
    cam.left = box.min.x - pad; cam.right = box.max.x + pad;
    cam.bottom = box.min.y - pad; cam.top = box.max.y + pad;
    cam.near = Math.max(0.1, -box.max.z - pad); cam.far = -box.min.z + pad; // the camera looks down -z
    cam.updateProjectionMatrix();
    this.renderer.shadowMap.needsUpdate = true;
  }

  /**
   * Whether each point (scene coordinates) sees the sun: a ray towards the sun that hits nothing that casts a
   * shadow. Glass and hidden objects do not block. Used to check the rendered sun patches.
   */
  sunlit(points, vector) {
    const dir = new THREE.Vector3(...vector).normalize();
    const blockers = [...this.modelGroup.children, ...this.contextGroup.children].filter((o) => o.isMesh && o.castShadow && o.visible);
    const ray = new THREE.Raycaster();
    ray.firstHitOnly = true;
    bvh(blockers);
    return points.map((p) => {
      ray.set(new THREE.Vector3(...p).addScaledVector(dir, 1e-3), dir);
      return ray.intersectObjects(blockers, false).length === 0;
    });
  }

  /**
   * Floor map of the sun-hours grid (sunhours.js): one flat square per grid point, coloured per cell, drawn just
   * above the floor without lighting so the colours read exactly as in the legend.
   */
  setHoursGrid(grid) {
    this.hoursMap = this.cellMap(grid);
  }

  /** The same on the inside walls: squares in each wall's plane, 1 cm into the room. */
  setHoursWallGrid(grid) {
    this.hoursWallMap = this.cellMap(grid, grid.normals);
  }

  /** Working-plane map of the daylight grid (daylight.js): same kind of squares, 0.85 m up. */
  setDaylightGrid(grid) {
    if (this.daylightMap) { this.scene.remove(this.daylightMap); this.daylightMap.geometry.dispose(); }
    this.daylightMap = this.cellMap(grid);
  }

  /** normals: per point, the square's facing (unit); none = flat squares facing up. */
  cellMap(grid, normals = null) {
    const n = grid.points.length / 3, h = grid.spacing / 2, lift = 0.004;
    const pos = new Float32Array(n * 18);
    const corners = [[-h, -h], [h, -h], [h, h], [-h, -h], [h, h], [-h, h]];
    for (let i = 0; i < n; i++) {
      let u = [1, 0, 0], v = [0, 1, 0], w = [0, 0, 1];
      if (normals) { // u along the wall, v up it, w = u × v facing the room
        w = [normals[3 * i], normals[3 * i + 1], normals[3 * i + 2]];
        const t = Math.hypot(w[0], w[1]) || 1;
        u = [-w[1] / t, w[0] / t, 0];
        v = [w[1] * u[2] - w[2] * u[1], w[2] * u[0] - w[0] * u[2], w[0] * u[1] - w[1] * u[0]];
      }
      const x = grid.points[3 * i] + w[0] * lift, y = grid.points[3 * i + 1] + w[1] * lift, z = grid.points[3 * i + 2] + w[2] * lift;
      corners.forEach(([a, b], k) => { pos.set([x + a * u[0] + b * v[0], y + a * u[1] + b * v[1], z + a * u[2] + b * v[2]], 18 * i + 3 * k); });
    }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geom.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 18), 3));
    const map = new THREE.Mesh(geom, new THREE.MeshBasicMaterial({ vertexColors: true, clippingPlanes: [this.clipPlane] }));
    map.visible = false;
    this.scene.add(map);
    return map;
  }

  /** colors: Float32Array, r,g,b (linear 0–1) per grid cell; null hides the map. */
  setHoursColors(colors) { this.paintCells(this.hoursMap, colors); }

  /** Colours of the wall map, the same way; null hides it. */
  setHoursWallColors(colors) { this.paintCells(this.hoursWallMap, colors); }

  setDaylightColors(colors) {
    this.paintCells(this.daylightMap, colors);
    this.setOvercast(!!colors);
  }

  paintCells(map, colors) {
    if (!map) return;
    map.visible = !!colors;
    if (colors) {
      const attr = map.geometry.getAttribute('color');
      for (let i = 0; i < colors.length / 3; i++) {
        for (let k = 0; k < 6; k++) attr.array.set(colors.subarray(3 * i, 3 * i + 3), 18 * i + 3 * k);
      }
      attr.needsUpdate = true;
    }
    this.requestRender();
  }

  /** Daylight grid cell under a screen point, or -1 (only while the daylight map is shown). */
  pickDaylightCell(clientX, clientY) {
    return this.daylightMap?.visible ? this.pickCell(this.daylightMap, clientX, clientY) : -1;
  }

  /**
   * Grid cell under a screen point (client pixels), or -1. Only cells below the section plane count. With `any`,
   * also when the map is hidden (to pick a room by clicking its floor).
   */
  pickHoursCell(clientX, clientY, any = false) {
    if (!this.hoursMap || (!any && !this.hoursMap.visible)) return -1;
    return this.pickCell(this.hoursMap, clientX, clientY);
  }

  /** Sun-hours cell under a screen point, on the floor or wall map: { wall, cell }, or null. */
  pickHours(clientX, clientY) {
    const maps = [this.hoursMap, this.hoursWallMap].filter((m) => m?.visible);
    if (!maps.length) return null;
    const hit = this.pickHit(maps, clientX, clientY);
    return hit ? { wall: hit.object === this.hoursWallMap, cell: Math.floor(hit.faceIndex / 2) } : null;
  }

  pickCell(map, clientX, clientY) {
    const hit = this.pickHit([map], clientX, clientY);
    return hit ? Math.floor(hit.faceIndex / 2) : -1;
  }

  /** Nearest hit on one of the maps, unless a model surface hides it (only below the section plane), or null. */
  pickHit(maps, clientX, clientY) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    // The nearest model surface in front of the map hides it (walls, furniture).
    const blockers = this.modelGroup.children.filter((o) => o.isMesh && o.visible && o.userData.category !== 'WindowSurface');
    const hits = ray.intersectObjects([...maps, ...blockers], false)
      .filter((hit) => hit.point.z <= this.clipPlane.constant);
    const hit = hits[0];
    return hit && maps.includes(hit.object) ? hit : null;
  }

  /**
   * Marks one room: the outline of its grid cells on the floor and its windows' reference points (dots). Pass
   * cells = null to clear.
   */
  setRoomHighlight(grid, cells, points = []) {
    if (this.roomMark) {
      this.scene.remove(this.roomMark);
      this.roomMark.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
      this.roomMark = null;
    }
    if (cells) {
      const h = grid.spacing / 2, key = (x, y) => `${Math.round(x * 100)},${Math.round(y * 100)}`;
      const edges = new Map(); // edge key → [x0, y0, x1, y1, z]; shared edges cancel out, the outline stays
      for (const i of cells) {
        const x = grid.points[3 * i], y = grid.points[3 * i + 1], z = grid.points[3 * i + 2] + 0.01;
        const c = [[x - h, y - h], [x + h, y - h], [x + h, y + h], [x - h, y + h]];
        for (let k = 0; k < 4; k++) {
          const a = c[k], b = c[(k + 1) % 4];
          const id = [key(...a), key(...b)].sort().join('|');
          if (edges.has(id)) edges.delete(id); else edges.set(id, [...a, ...b, z]);
        }
      }
      const pos = [];
      for (const [x0, y0, x1, y1, z] of edges.values()) pos.push(x0, y0, z, x1, y1, z);
      const lineGeom = new THREE.BufferGeometry();
      lineGeom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      this.roomMark = new THREE.Group();
      this.roomMark.add(new THREE.LineSegments(lineGeom, new THREE.LineBasicMaterial({ color: 0xe07a5f, clippingPlanes: [this.clipPlane] })));
      // Reference points sit on the inside face of the wall, which the camera often sees from behind: drawn on
      // top of everything, with a white ring, so they stay visible.
      const ringGeom = new THREE.SphereGeometry(0.11, 16, 12), dotGeom = new THREE.SphereGeometry(0.08, 16, 12);
      for (const p of points) {
        const ring = new THREE.Mesh(ringGeom, new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false }));
        const dot = new THREE.Mesh(dotGeom, new THREE.MeshBasicMaterial({ color: 0xe07a5f, depthTest: false }));
        ring.renderOrder = 10; dot.renderOrder = 11;
        ring.position.set(...p);
        this.roomMark.add(ring);
        dot.position.set(...p);
        this.roomMark.add(dot);
      }
      this.roomMark.visible = !this.eye; // standing in the room, the marks would only be in the way
      this.scene.add(this.roomMark);
    }
    this.requestRender();
  }

  /**
   * Surface point under a screen point (client pixels): { point, normal } in scene coordinates, the normal turned
   * towards the camera; or null. Glass and anything above the section plane are skipped.
   */
  pickSurface(clientX, clientY) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const meshes = this.modelGroup.children.filter((o) => o.isMesh && o.visible && o.userData.category !== 'WindowSurface');
    const hit = ray.intersectObjects(meshes, false).find((h) => h.point.z <= this.clipPlane.constant);
    if (!hit?.face) return null;
    const normal = hit.face.normal.clone();
    if (normal.dot(ray.ray.direction) > 0) normal.negate(); // DoubleSide: the face the camera sees
    return { point: hit.point.clone(), normal, category: hit.object.userData.category };
  }

  /** Marker for the analysed point; null removes it. Drawn on top, like the reference points. */
  /** Distance from a point along a direction to the first visible house surface (glass excepted), or Infinity. */
  reach(p, d) {
    const ray = this.reachRay || (this.reachRay = new THREE.Raycaster());
    ray.firstHitOnly = true;
    const dir = new THREE.Vector3(...d);
    ray.set(new THREE.Vector3(...p).addScaledVector(dir, 0.02), dir);
    const meshes = this.modelGroup.children.filter((o) => o.isMesh && o.visible && o.userData.category !== 'WindowSurface');
    const hit = ray.intersectObjects(bvh(meshes), false)[0];
    return hit ? hit.distance + 0.02 : Infinity;
  }

  /** Windows for the light shafts: rooms.findWindows() and their outlines from shafts.windowOutlines(). */
  setShafts(windows, outlines) {
    this.shafts.setWindows(windows, outlines);
    if (this.sunState) this.setSun(this.sunState);
  }

  setShaftsVisible(on) {
    this.shaftsOn = on;
    if (this.sunState) this.setSun(this.sunState);
  }

  setPointMarker(p) {
    if (!this.pointMark) {
      this.pointMark = new THREE.Group();
      const ring = new THREE.Mesh(new THREE.SphereGeometry(0.13, 20, 14), new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false }));
      const dot = new THREE.Mesh(new THREE.SphereGeometry(0.095, 20, 14), new THREE.MeshBasicMaterial({ color: 0x338ced, depthTest: false }));
      ring.renderOrder = 12; dot.renderOrder = 13;
      this.pointMark.add(ring, dot);
      this.scene.add(this.pointMark);
    }
    this.pointMark.visible = !!p;
    if (p) this.pointMark.position.set(...p);
    this.requestRender();
  }

  /** The day's path: unit sun vectors ([east, north, up]); only the part above the horizon is drawn. */
  setSunPath(vectors) {
    const pts = vectors.filter((v) => v[2] > -0.005).map((v) => new THREE.Vector3(...v).multiplyScalar(this.pathRadius));
    this.pathLine.geometry.dispose();
    this.pathLine.geometry = new THREE.BufferGeometry().setFromPoints(pts);
    this.requestRender();
  }

  /** 'outside' | 'ground' | 'attic': section height and camera. */
  setView(name, animate = true) {
    const floors = this.floorLevels.length ? this.floorLevels : [0];
    let target, dir, dist;
    this.setEyeMode(false);
    this.interior = name !== 'outside';
    this.updateAmbient();
    if (this.sunState) this.setSun(this.sunState); // light shafts show in the floor views only
    if (name === 'outside') {
      this.clipPlane.constant = 1e6;
      // About 20° above the ground, looking about 15° down at a point a little above the house: the house sits
      // just below the middle and a band of sky (sky.js) shows above the horizon.
      dir = new THREE.Vector3(0.45, -0.75, 0.32);
      // With neighbours, step back so the ones in front of the camera (south) are in the picture too.
      dist = this.radius * (this.contextCorners.length ? 8 : 5);
      target = this.center.clone();
      target.z += dist * 0.09;
    } else {
      const i = name === 'attic' ? floors.length - 1 : 0;
      const floor = floors[i];
      this.clipPlane.constant = this.cutLevels?.[i] ?? floor + 2; // keep everything below the cut
      target = new THREE.Vector3(0, 0, floor);
      dir = new THREE.Vector3(0.22, -0.5, 1);
      dist = this.radius * 2.7;
    }
    const position = target.clone().add(dir.normalize().multiplyScalar(dist));
    this.moveCamera(position, target, FOV, animate);
  }

  /**
   * Eye level in a room: the camera stands at `eye` looking at `look` (scene coordinates), with a wider
   * lens, the house whole (no section) and the room's light. Dragging turns the head instead of circling the house;
   * no zoom or pan. setView() leaves it.
   */
  setEye(eye, look, animate = true) {
    this.setEyeMode(true);
    this.interior = true;
    this.updateAmbient();
    if (this.sunState) this.setSun(this.sunState); // light shafts
    const target = new THREE.Vector3(...eye);
    const dir = new THREE.Vector3(...look).sub(target).normalize();
    // The section stays while the camera flies in from above (else it goes through the roof); the room gets its
    // ceiling back once there.
    const done = () => { if (this.eye) { this.clipPlane.constant = 1e6; this.requestRender(); } };
    // The controls turn the camera about their target: put the target at the eye, the camera a hair behind it.
    this.moveCamera(target.clone().addScaledVector(dir, -0.01), target, EYE_FOV, animate, done);
  }

  setEyeMode(on) {
    this.eye = on;
    const c = this.controls;
    c.enableZoom = c.enablePan = !on;
    c.rotateSpeed = on ? -0.35 : 1; // drag the view, as in a panorama
    c.minPolarAngle = on ? 0.2 : 0;
    c.maxPolarAngle = on ? Math.PI - 0.2 : Math.PI / 2 - 0.03; // outside: stay above the ground
    this.camera.near = on ? 0.03 : 0.1;
    this.camera.updateProjectionMatrix();
    if (this.roomMark) this.roomMark.visible = !on;
  }

  /** Moves the camera and the controls' target to new places and field of view, over 0.65 s or at once. */
  moveCamera(position, target, fov, animate, done = null) {
    if (!animate) {
      this.camera.position.copy(position);
      this.controls.target.copy(target);
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
      this.controls.update();
      this.requestRender();
      done?.();
      return;
    }
    const p0 = this.camera.position.clone(), t0 = this.controls.target.clone(), f0 = this.camera.fov;
    const start = performance.now(), ms = 650;
    this._camDone = done;
    this._camAnim = (now) => {
      const k = easeInOut(Math.min(1, (now - start) / ms));
      this.camera.position.lerpVectors(p0, position, k);
      this.controls.target.lerpVectors(t0, target, k);
      this.camera.fov = f0 + (fov - f0) * k;
      this.camera.updateProjectionMatrix();
      this.requestRender();
      if (k >= 1) { this._camAnim = null; done?.(); }
    };
    this.requestRender();
  }

  /** Screen-up direction as a compass bearing (radians clockwise from north), for the north arrow. */
  heading() {
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.camera.quaternion);
    return Math.atan2(up.x, up.y);
  }
}

/** Meshes given a bounding-volume tree for fast rays (built once per mesh; the house and its surroundings never move). */
function bvh(meshes) {
  for (const m of meshes) {
    if (m.geometry.boundsTree) continue;
    m.geometry.computeBoundsTree = computeBoundsTree;
    m.geometry.computeBoundsTree();
    m.raycast = acceleratedRaycast;
  }
  return meshes;
}

// ---- The sun on its path ---------------------------------------------------------------------------------------

// Colour of the sun by altitude (degrees): deep orange on the horizon, golden when low, pale gold when high (never
// white: it has to stand out from a pale sky).
const SUN_DISC_STOPS = [[-1, 0xff6a2e], [4, 0xff9a45], [12, 0xffc56e], [25, 0xffd98e], [45, 0xffe7b4]];

/** sRGB colour of the sun disc at an altitude, set into c. */
export function sunDiscColor(altitude, c) {
  const S = SUN_DISC_STOPS;
  if (altitude <= S[0][0]) return c.setHex(S[0][1], THREE.SRGBColorSpace);
  for (let i = 1; i < S.length; i++) {
    if (altitude <= S[i][0]) {
      const t = (altitude - S[i - 1][0]) / (S[i][0] - S[i - 1][0]);
      return c.setHex(S[i - 1][1], THREE.SRGBColorSpace).lerp(new THREE.Color().setHex(S[i][1], THREE.SRGBColorSpace), t);
    }
  }
  return c.setHex(S.at(-1)[1], THREE.SRGBColorSpace);
}

/** A radial gradient on a square canvas: stops [[offset 0–1, alpha 0–1], …] in white. */
function radialTexture(stops, size = 256) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  for (const [o, a] of stops) grad.addColorStop(o, `rgba(255,255,255,${a})`);
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * The sun on the path diagram: a bright disc that always faces the camera, with a soft halo around it. Its colour
 * follows the sun's altitude, and the halo is larger near the horizon. The house and the neighbours hide it as they
 * would the real sun. Under the overcast sky of the daylight map the halo goes and the disc pales.
 */
class SunDisc {
  constructor(radius) {
    this.radius = radius;
    this.group = new THREE.Group();
    const sprite = (map, blending, order) => {
      const m = new THREE.SpriteMaterial({ map, transparent: true, depthWrite: false, fog: false, blending, toneMapped: false });
      const sp = new THREE.Sprite(m);
      sp.renderOrder = order;
      this.group.add(sp);
      return sp;
    };
    // Halo: a wide, faint glow, added to what is behind it.
    this.halo = sprite(radialTexture([[0, 0.55], [0.12, 0.35], [0.35, 0.1], [0.7, 0.02], [1, 0]]), THREE.AdditiveBlending, 8);
    // Disc: a crisp edge with a little bloom just outside it, white at the centre.
    this.disc = sprite(radialTexture([[0, 1], [0.6, 1], [0.7, 0.9], [0.78, 0.25], [1, 0]]), THREE.NormalBlending, 9);
    this.core = sprite(radialTexture([[0, 1], [0.35, 0.8], [0.6, 0]]), THREE.AdditiveBlending, 10);
    this.color = new THREE.Color();
  }

  update(altitude, overcast) {
    this.group.visible = altitude > -0.8;
    const r = this.radius;
    const low = 1 - Math.min(1, Math.max(0, altitude / 30)); // 1 on the horizon, 0 from 30° up
    sunDiscColor(altitude, this.color);
    this.disc.material.color.copy(this.color);
    this.disc.scale.setScalar(r * 0.12);
    this.core.material.color.copy(this.color).lerp(new THREE.Color(1, 1, 1), 0.45);
    this.core.scale.setScalar(r * 0.07);
    this.halo.material.color.copy(this.color);
    this.halo.scale.setScalar(r * (0.45 + 0.45 * low));
    this.halo.material.opacity = 0.55 + 0.45 * low; // a pale day sky needs less: added light washes out
    this.halo.visible = !overcast;
    this.core.visible = !overcast;
    this.disc.material.opacity = overcast ? 0.45 : 1;
  }
}
