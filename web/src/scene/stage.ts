// The 3D stage: renderer, scene, layers, render loop (on demand) and picking.
import * as THREE from 'three';
import type { Bridge, Building, Flow, Gate, Resource, Route, Segment, Traffic, World } from '../types';
import type { Theme } from './theme';
import { BuildingLayer } from './buildings';
import { GateLayer } from './gates';
import { BridgeLayer } from './bridges';
import { TILE_H } from './levels';
import { NetworkLayer } from './network';
import { FlowLayer } from './flows';
import { TrafficLayer } from './traffic';
import { PlanChangeLayer } from './planChanges';
import { NetIndex, drawnWidth, pixelsPerMetre } from '../logic/network';
import { CartLayer } from './carts';
import { AreaLayer } from './areas';
import { StreetLayer, type StreetItem } from './streets';
import { SharedLayer } from './shared';
import { ScaffoldLayer } from './scaffold';
import { WorkLayer } from './work';
import { ChangeLayer } from './changes';
import { GhostLayer } from './ghost';
import { ResourceLayer } from './resources';
import { MarkerLayer } from './markers';
import { TerrainLayer } from './terrain';
import { AnnexLayer } from './annexes';
import { WallLayer } from './walls';
import { AfterLayer } from './after';
import { AbstractionLayer } from './abstractions';
import { AbsIndex, type AbsStyleSetting } from '../logic/abstractions';
import { CameraRig } from '../camera/rig';

export type Pick =
  | { type: 'building'; building: Building; point: THREE.Vector3 }
  | { type: 'gate'; gate: Gate; point: THREE.Vector3 }
  | { type: 'bridge'; bridge: Bridge; point: THREE.Vector3 }
  | { type: 'resource'; resource: Resource; point: THREE.Vector3 }
  | { type: 'route'; route: Route; point: THREE.Vector3; via: 'cart' }
  | { type: 'street'; item: StreetItem; point: THREE.Vector3 }
  | { type: 'flow'; flow: Flow; point: THREE.Vector3 }
  | { type: 'traffic'; traffic: Traffic; point: THREE.Vector3 }
  | { type: 'segment'; segId: string; point: THREE.Vector3 }
  | { type: 'area'; areaId: string; point: THREE.Vector3 }
  /** a change of the open PR: its icon, its ghost building or its tinted annex (path of the changed file) */
  | { type: 'change'; path: string; point: THREE.Vector3 | null; via: 'icon' | 'ghost' | 'annex' }
  | { type: 'ground'; point: THREE.Vector3 };

/** What the pointer hovers: a building (index), a street, a flow or a road segment. */
export type Hover = { type: 'building'; bi: number } | { type: 'change'; path: string } | { type: 'street'; id: string } | { type: 'flow'; id: string } | { type: 'traffic'; id: string } | { type: 'segment'; id: string } | null;

export class WebGLUnavailable extends Error {}

export class Stage {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(45, 1, 0.5, 5000);
  rig: CameraRig;
  buildings!: BuildingLayer;
  gates!: GateLayer;
  bridges!: BridgeLayer;
  terrain!: TerrainLayer;
  network!: NetworkLayer;
  flows!: FlowLayer;
  traffic!: TrafficLayer;
  planChanges!: PlanChangeLayer;
  netIdx!: NetIndex;
  carts!: CartLayer;
  scaffold!: ScaffoldLayer;
  /** work ordered here: construction sites coloured by Friday's progress */
  work!: WorkLayer;
  changes!: ChangeLayer;
  resources!: ResourceLayer;
  /** the estate being moved by hand (kept across reloads of the world) */
  ghost = new GhostLayer();
  markers!: MarkerLayer;
  areas!: AreaLayer;
  /** annexes of homesteads (gardens, watchtowers...) */
  annexes!: AnnexLayer;
  /** walls and gatehouses of sealed estates */
  walls!: WallLayer;
  /** "Po" of a refactor proposal: new estates and the lots moved buildings leave */
  after!: AfterLayer;
  streets!: StreetLayer;
  shared!: SharedLayer;
  /** abstractions in the owner's style (gatehouses, market squares, blueprints) and the selection's "implementuje" links */
  abstractions!: AbstractionLayer;
  /** the style of the abstractions ("Sterowanie"); set before `load`, changed with `setAbstractionStyle` */
  absSetting: AbsStyleSetting = 'auto';
  private routeList: Route[] = [];
  /** width of a road as drawn at a road scale (bands are capped by it) */
  roadWidth: (s: Segment, scale: number) => number = () => 0;
  private worldGroup = new THREE.Group();
  private ray = new THREE.Raycaster();
  private dirty = true;
  private last = performance.now();
  private lastRender = 0;
  /** time of the last decoration step (sails, smoke) */
  private decorAt = 0;
  private hemi: THREE.HemisphereLight;
  private sun: THREE.DirectionalLight;
  /** per-frame hooks: before render (dt) and after a camera change */
  onTick: ((dt: number) => boolean)[] = [];
  onView: (() => void)[] = [];
  /** the traffic lanes moved (a new road scale): carts must follow */
  onLanes: (() => void)[] = [];
  private lastViewKey = '';
  frames = 0;

  constructor(private host: HTMLElement, public reducedMotion: () => boolean, private small: () => boolean = () => false) {
    try {
      this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    } catch {
      throw new WebGLUnavailable('WebGL niedostępny');
    }
    if (!this.renderer.getContext()) throw new WebGLUnavailable('WebGL niedostępny');
    this.renderer.setPixelRatio(this.pixelRatio());
    // one static shadow map for the whole town: drawn again only when the models change (load, detail, hidden), so a
    // frame costs one shadow lookup per pixel and no extra pass
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.domElement.className = 'stage-canvas';
    host.appendChild(this.renderer.domElement);
    this.hemi = new THREE.HemisphereLight(0xffffff, 0x888888, 1.5);
    this.sun = new THREE.DirectionalLight(0xffffff, 2);
    this.sun.position.set(-0.6, 1, 0.45);
    this.sun.castShadow = true;
    const size = Math.min(this.small() ? 2048 : 4096, this.renderer.capabilities.maxTextureSize || 2048);
    this.sun.shadow.mapSize.set(size, size);
    this.sun.shadow.bias = -0.00003;
    this.sun.shadow.normalBias = 0.12;
    this.scene.add(this.hemi, this.sun, this.sun.target, this.worldGroup, this.ghost.group);
    this.rig = new CameraRig(this.camera, { minX: 0, minZ: 0, maxX: 100, maxZ: 100 });
    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
    requestAnimationFrame(this.loop);
  }

  /** Phones and tablets draw at most 1.5 device pixels per CSS pixel (with antialiasing that still looks sharp, at about half the fill cost of 2). */
  private pixelRatio(): number { return Math.min(this.small() ? 1.5 : 2, window.devicePixelRatio || 1); }

  /** Fit the canvas to its host. Setting a canvas size clears it, so only a real change does, and it is drawn again at once (no blank frame). */
  resize(): void {
    const pr = this.pixelRatio();
    const size = this.renderer.getSize(new THREE.Vector2());
    if (this.renderer.getPixelRatio() === pr && size.x === (this.host.clientWidth || 1) && size.y === (this.host.clientHeight || 1)) return;
    if (this.renderer.getPixelRatio() !== pr) this.renderer.setPixelRatio(pr);
    const w = this.host.clientWidth || 1, h = this.host.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (this.buildings) this.renderer.render(this.scene, this.camera);
    this.wake();
  }

  load(world: World, theme: Theme): void {
    this.unload();
    this.scene.background = new THREE.Color(theme.sky);
    const span = Math.max(world.bounds.maxX - world.bounds.minX, world.bounds.maxZ - world.bounds.minZ, 100);
    this.scene.fog = new THREE.Fog(theme.fog, span * 1.6, span * 4.5);
    this.hemi.color.setHex(theme.hemiSky);
    this.hemi.groundColor.setHex(theme.hemiGround);
    this.hemi.intensity = theme.hemi;
    this.sun.color.setHex(theme.sunColor);
    this.sun.intensity = theme.sun;
    this.netIdx = new NetIndex(world.network);
    this.terrain = new TerrainLayer(world, theme);
    this.gates = new GateLayer(world.gates, theme);
    this.bridges = new BridgeLayer(world.terrain.bridges, world.terrain.islands, theme);
    this.areas = new AreaLayer(world.areas, world.buildings, theme);
    this.shared = new SharedLayer(world.buildings, theme);
    this.routeList = world.routes;
    this.trafficList = world.traffic ?? [];
    this.buildings = new BuildingLayer(world.buildings, theme);
    this.decorAt = 0;
    this.buildings.group.position.y = TILE_H;
    this.annexes = new AnnexLayer(world.buildings, theme);
    this.annexes.group.position.y = TILE_H;
    this.walls = new WallLayer(world.areas, world.network, theme);
    this.abstractions = new AbstractionLayer(world.buildings, world.areas, this.walls.walls, new AbsIndex(world.abstractions ?? []), this.absSetting, theme);
    this.buildings.setHidden(this.abstractions.hidden);
    this.after = new AfterLayer();
    this.buildingList = world.buildings;
    this.network = new NetworkLayer(world, this.netIdx, theme);
    this.streets = new StreetLayer(theme, this.netIdx, (sg, scale) => this.roadWidth(sg, scale));
    // bands never get wider than the road as drawn (a bridge: its deck)
    const deck = new Map(world.terrain.bridges.filter((b) => b.segmentId).map((b) => [b.segmentId!, b.width]));
    this.roadWidth = (sg, scale) => drawnWidth(sg, scale, deck.get(sg.id));
    this.flows = new FlowLayer(world.flows, theme, this.netIdx, this.roadWidth);
    this.traffic = new TrafficLayer(world.traffic ?? [], theme, this.netIdx, this.roadWidth);
    this.planChanges = new PlanChangeLayer(this.netIdx, this.roadWidth);
    this.carts = new CartLayer();
    this.scaffold = new ScaffoldLayer(world.buildings, this.reducedMotion);
    this.work = new WorkLayer(world.buildings, this.reducedMotion);
    this.markers = new MarkerLayer(world.buildings);
    this.changes = new ChangeLayer(world.buildings);
    this.resources = new ResourceLayer(world.resources, world.terrain.islands);
    this.worldGroup.add(this.terrain.group, this.bridges.group, this.gates.group, this.areas.group, this.walls.group, this.abstractions.group, this.after.group, this.shared.group, this.buildings.group, this.annexes.group, this.network.group, this.flows.group,
      this.traffic.group, this.planChanges.group, this.streets.group, this.carts.group, this.scaffold.group, this.work.group, this.markers.group, this.changes.group, this.resources.group);
    this.fitShadow(world);
    this.updateDetail();
    this.castShadows();
    this.rig.setBounds(world.bounds);
    this.wake();
  }

  /** Point the sun's shadow camera at the whole land (an orthographic box round the islands, seen from the sun). */
  private fitShadow(world: World): void {
    // the land only (the world's bounds also hold open sea): a tighter box gives sharper shadows
    const b = { minX: Infinity, minZ: Infinity, maxX: -Infinity, maxZ: -Infinity };
    for (const isl of world.terrain.islands) for (const [x, z] of isl.outline) {
      b.minX = Math.min(b.minX, x); b.maxX = Math.max(b.maxX, x); b.minZ = Math.min(b.minZ, z); b.maxZ = Math.max(b.maxZ, z);
    }
    if (!Number.isFinite(b.minX)) Object.assign(b, world.bounds);
    const cx = (b.minX + b.maxX) / 2, cz = (b.minZ + b.maxZ) / 2;
    const r = Math.hypot(b.maxX - b.minX, b.maxZ - b.minZ) / 2 + 12;
    const dir = new THREE.Vector3(-0.6, 1, 0.45).normalize();
    this.sun.target.position.set(cx, 0, cz);
    this.sun.position.set(cx + dir.x * r * 1.5, dir.y * r * 1.5, cz + dir.z * r * 1.5);
    const cam = this.sun.shadow.camera;
    cam.left = -r; cam.right = r; cam.top = r; cam.bottom = -r;
    cam.near = 1; cam.far = r * 3;
    cam.updateProjectionMatrix();
    this.sun.target.updateMatrixWorld();
  }

  /**
   * Which meshes cast and take the sun's shadow: the solid models (buildings, annexes, walls, gates, abstractions,
   * resources, shared plinths) cast, every opaque Lambert surface takes it; then the static map is drawn again.
   * Called on load and whenever a layer swaps its meshes (detail levels, hidden models).
   */
  private shadowsStale = false;
  private flagsStale = false;
  private castShadows(redraw = true): void {
    this.shadowsStale = this.flagsStale = false;
    if (!this.buildings) return;
    const casters = new Set<THREE.Object3D>();
    for (const g of [this.buildings.group, this.annexes.group, this.walls.group, this.gates.group, this.abstractions.group, this.resources.group, this.shared.group]) {
      g.traverse((o) => casters.add(o));
    }
    this.worldGroup.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const mat = m.material as THREE.Material;
      const solid = !Array.isArray(mat) && (mat as THREE.MeshLambertMaterial).isMeshLambertMaterial && !mat.transparent;
      m.receiveShadow = solid;
      m.castShadow = solid && casters.has(m) && m.name !== 'sails';
    });
    if (redraw) this.renderer.shadowMap.needsUpdate = true;
  }

  private unload(): void {
    if (!this.buildings) return;
    for (const l of [this.buildings, this.annexes, this.walls, this.abstractions, this.after, this.terrain, this.bridges, this.gates, this.areas, this.shared, this.streets, this.network, this.flows, this.traffic, this.planChanges, this.carts, this.scaffold, this.work, this.markers, this.changes, this.resources]) l.dispose();
    this.worldGroup.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) { m.geometry?.dispose(); }
    });
    this.worldGroup.clear();
  }

  wake(): void { this.dirty = true; }

  private loop = (now: number) => {
    requestAnimationFrame(this.loop);
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    let busy = false;
    for (const f of this.onTick) busy = f(dt) || busy;
    if (this.buildings) {
      if (this.scaffold.update(this.reducedMotion() ? 10 : dt)) busy = true;
      if (this.carts.active) {
        // ambient traffic is throttled to ~30 fps
        if (now - this.lastRender > 30 || busy || this.rig.moving) { this.carts.update(this.reducedMotion() ? 0 : dt); busy = true; }
      }
    }
    const moving = this.rig.moving;
    this.rig.update(dt);
    // decoration moves with every rendered frame, and on its own only at ~6 fps so idling stays cheap
    if (this.buildings && (this.buildings.animated || this.terrain.animated || this.work.animated) && !this.reducedMotion() && !document.hidden) {
      const due = now - this.decorAt > 160;
      if (this.dirty || busy || moving || due) {
        if (this.buildings.animated) this.buildings.animate(Math.min(0.2, (now - (this.decorAt || now)) / 1000));
        this.terrain.animate(now / 1000);
        if (this.work.animated) this.work.animate(now / 1000);
        this.decorAt = now;
        if (due) busy = true;
      }
    }
    if (!(this.dirty || busy || moving)) return;
    this.dirty = false;
    this.lastRender = now;
    this.renderer.render(this.scene, this.camera);
    this.frames++;
    const c = this.rig.cur;
    const key = `${c.tx.toFixed(2)},${c.tz.toFixed(2)},${c.r.toFixed(2)},${c.yaw.toFixed(4)},${c.pitch.toFixed(4)},${this.host.clientWidth}x${this.host.clientHeight}`;
    if (key !== this.lastViewKey) {
      this.lastViewKey = key;
      if (this.updateDetail()) this.dirty = true;
      if (this.shadowsStale || this.flagsStale) this.castShadows(this.shadowsStale);
      for (const f of this.onView) f();
    }
  };

  /** Level of detail of the road network for the current zoom; true when it changed. */
  private updateDetail(): boolean {
    if (!this.network) return false;
    const ppm = pixelsPerMetre(this.host.clientHeight || 800, this.rig.cur.r, this.camera.fov);
    // the streets first: the flows keep off the roads they cover
    const g = this.streets.setDetail(ppm), a = this.network.setDetail(ppm), b = this.flows.setDetail(ppm), d = this.buildings.setDetail(ppm), e = this.traffic.setDetail(ppm), f = this.planChanges.setDetail(ppm);
    const h = this.carts.setDetail(ppm), i = this.annexes.setDetail(ppm), j = this.walls.setDetail(ppm), k = this.abstractions.setDetail(ppm);
    const w = this.work.setDetail(ppm), l = this.areas.setDetail(ppm);
    if (e) this.onLanes.forEach((fn) => fn());
    // the models or the road meshes were swapped: their shadow flags and the static shadow map follow
    if (d || i || j || k) this.shadowsStale = true;
    if (a && !this.shadowsStale) this.flagsStale = true;
    const c = this.gates.updateBanners(this.camera, this.host.clientHeight || 800, this.bannerFocus);
    return a || b || c || d || e || f || g || h || i || j || k || w || l;
  }

  /** Draw the abstractions in another style: only their layer is built again (and the blueprints' models hidden). */
  setAbstractionStyle(setting: AbsStyleSetting, world: World, theme: Theme): void {
    this.absSetting = setting;
    if (!this.abstractions) return;
    const ix = this.abstractions.ix;
    this.worldGroup.remove(this.abstractions.group);
    this.abstractions.dispose();
    this.abstractions = new AbstractionLayer(world.buildings, world.areas, this.walls.walls, ix, setting, theme);
    this.buildings.setHidden(this.abstractions.hidden);
    this.worldGroup.add(this.abstractions.group);
    this.castShadows();
    this.abstractions.setDetail(pixelsPerMetre(this.host.clientHeight || 800, this.rig.cur.r, this.camera.fov));
    this.wake();
  }

  private bannerFocus: ReadonlySet<string> = new Set();
  /** Gates whose name banner shows whatever the zoom (the selected gate). */
  setBannerFocus(ids: string[]): void {
    const next = new Set(ids);
    if (next.size === this.bannerFocus.size && ids.every((id) => this.bannerFocus.has(id))) return;
    this.bannerFocus = next;
    if (this.gates?.updateBanners(this.camera, this.host.clientHeight || 800, next)) this.wake();
  }

  private rayAt(x: number, y: number): void {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    this.ray.setFromCamera(new THREE.Vector2((x / w) * 2 - 1, -(y / h) * 2 + 1), this.camera);
  }

  /**
   * Pick the object under a canvas pixel. Gates win over carts, carts over buildings and bridges, those over streets,
   * streets over flows, flows over road segments and those over estate plots.
   */
  pick(x: number, y: number): Pick | null {
    if (!this.buildings) return null;
    // the change icons float over everything (drawn without depth test): one under the pointer wins at once
    const icon = this.pickChangeIcon(x, y);
    if (icon) return { type: 'change', path: icon, point: null, via: 'icon' };
    this.rayAt(x, y);
    const street = this.streets.pickMesh;
    const targets: THREE.Object3D[] = [...this.gates.pickables, this.bridges.pick, ...this.resources.meshes, ...this.carts.meshes, ...this.buildings.meshes, ...this.annexes.meshes, ...this.abstractions.meshes, ...this.changeTargets(), this.network.pick, this.flows.pick,
      this.traffic.pick, this.areas.plots, ...(street ? [street] : [])];
    const hits = this.ray.intersectObjects(targets, false);
    let best: Pick | null = null;
    let bestRank = 99;
    for (const hit of hits.slice(0, 24)) {
      const gate = this.gates.gateOf(hit);
      if (gate && bestRank > 0) { best = { type: 'gate', gate, point: hit.point }; bestRank = 0; continue; }
      const res = this.resources.resourceOf(hit);
      if (res && bestRank > 2) { best = { type: 'resource', resource: res, point: hit.point }; bestRank = 2; continue; }
      const bridge = this.bridges.bridgeOf(hit);
      if (bridge && bestRank > 2) { best = { type: 'bridge', bridge, point: hit.point }; bestRank = 2; continue; }
      const cart = this.carts.ownerOf(hit);
      if (cart && bestRank > 1) {
        const route = cart.type === 'route' ? this.routeList.find((r) => r.id === cart.id) : undefined;
        const item = cart.type === 'street' ? this.streets.items.find((i) => i.id === cart.id) : undefined;
        const line = cart.type === 'traffic' ? this.trafficList.find((t) => t.id === cart.id) : undefined;
        if (line) { best = { type: 'traffic', traffic: line, point: hit.point }; bestRank = 1; continue; }
        if (route) { best = { type: 'route', route, point: hit.point, via: 'cart' }; bestRank = 1; continue; }
        if (item) { best = { type: 'street', item, point: hit.point }; bestRank = 1; continue; }
      }
      // a ghost building and the tinted annex of a changed satellite stand for their change
      const ch = this.changeOf(hit);
      if (ch && bestRank > 2) { best = { type: 'change', path: ch.path, point: hit.point, via: ch.via }; bestRank = 2; continue; }
      const bi = Math.max(this.buildings.ownerOf(hit), this.annexes.ownerOf(hit), this.abstractions.ownerOf(hit));
      if (bi >= 0 && bestRank > 2) { best = { type: 'building', building: this.buildingList[bi], point: hit.point }; bestRank = 2; continue; }
      const it = this.streets.itemOf(hit);
      if (it && bestRank > 3) { best = { type: 'street', item: it, point: hit.point }; bestRank = 3; continue; }
      const flow = this.flows.flowOf(hit);
      if (flow && bestRank > 4) { best = { type: 'flow', flow, point: hit.point }; bestRank = 4; continue; }
      const line = this.traffic.trafficOf(hit);
      if (line && bestRank > 4) { best = { type: 'traffic', traffic: line, point: hit.point }; bestRank = 4; continue; }
      const seg = this.network.segmentOf(hit);
      if (seg && bestRank > 5) { best = { type: 'segment', segId: seg, point: hit.point }; bestRank = 5; continue; }
      const area = this.areas.areaOf(hit);
      if (area && bestRank > 6) { best = { type: 'area', areaId: area, point: hit.point }; bestRank = 6; }
      if (best && hit.distance > hits[0].distance + 30) break;
    }
    if (best) return best;
    const g = this.rig.groundAt((x / this.host.clientWidth) * 2 - 1, -(y / this.host.clientHeight) * 2 + 1);
    return g ? { type: 'ground', point: g } : null;
  }

  /** Hover target under a canvas pixel: buildings first, then streets, flows and road segments. */
  pickHover(x: number, y: number): Hover {
    if (!this.buildings) return null;
    const icon = this.pickChangeIcon(x, y);
    if (icon) return { type: 'change', path: icon };
    this.rayAt(x, y);
    const street = this.streets.pickMesh;
    const hits = this.ray.intersectObjects([...this.buildings.meshes, ...this.annexes.meshes, ...this.abstractions.meshes, ...this.changeTargets(), this.flows.pick, this.traffic.pick, this.network.pick, ...(street ? [street] : [])], false);
    let best: Hover = null, rank = 9;
    for (const hit of hits.slice(0, 12)) {
      const ch = this.changeOf(hit);
      if (ch) { if (rank > 0) { best = { type: 'change', path: ch.path }; rank = 0; } continue; }
      const bi = Math.max(this.buildings.ownerOf(hit), this.annexes.ownerOf(hit), this.abstractions.ownerOf(hit));
      if (bi >= 0) { if (rank > 0) { best = { type: 'building', bi }; rank = 0; } continue; }
      const it = this.streets.itemOf(hit);
      if (it && rank > 1) { best = { type: 'street', id: it.id }; rank = 1; continue; }
      const f = this.flows.flowOf(hit);
      if (f && rank > 2) { best = { type: 'flow', id: f.id }; rank = 2; continue; }
      const t = this.traffic.trafficOf(hit);
      if (t && rank > 2) { best = { type: 'traffic', id: t.id }; rank = 2; continue; }
      const sg = this.network.segmentOf(hit);
      if (sg && rank > 3) { best = { type: 'segment', id: sg }; rank = 3; }
    }
    return best;
  }

  buildingList: Building[] = [];
  trafficList: Traffic[] = [];

  /** The change icon under a canvas pixel (path of its file), or null. */
  pickChangeIcon(x: number, y: number): string | null {
    if (!this.changes) return null;
    return this.changes.pickIcon(this.camera, x, y, this.host.clientWidth || 1, this.host.clientHeight || 1)?.path ?? null;
  }

  /** Meshes standing for changes in a raycast: the ghost buildings (when any is drawn). */
  private changeTargets(): THREE.Object3D[] {
    const g = this.changes?.ghostMesh;
    return g && g.visible && g.count ? [g] : [];
  }

  /** The change a raycast hit stands for: a ghost building, or a tinted annex of a changed satellite. */
  private changeOf(hit: THREE.Intersection): { path: string; via: 'ghost' | 'annex' } | null {
    const g = this.changes.pathOfGhost(hit);
    if (g) return { path: g, via: 'ghost' };
    const a = this.annexes.annexAt(hit);
    const b = a ? this.buildingList[a.bi] : undefined;
    const p = a && b ? this.changes.pathOfAnnex(b.id, a.kind) : null;
    return p ? { path: p, via: 'annex' } : null;
  }

  /** World point to canvas pixels. */
  project(x: number, y: number, z: number): { sx: number; sy: number; visible: boolean; depth: number } {
    const v = new THREE.Vector3(x, y, z).project(this.camera);
    const w = this.host.clientWidth, h = this.host.clientHeight;
    const visible = v.z > -1 && v.z < 1 && v.x > -1.15 && v.x < 1.15 && v.y > -1.15 && v.y < 1.15;
    return { sx: (v.x + 1) * 0.5 * w, sy: (1 - v.y) * 0.5 * h, visible, depth: v.z };
  }

  /** Approximate on-screen size (px) of a ground rectangle. */
  screenSize(rect: { x: number; z: number; w: number; d: number }): number {
    const a = this.project(rect.x, 0, rect.z), b = this.project(rect.x + rect.w, 0, rect.z + rect.d);
    const c = this.project(rect.x + rect.w, 0, rect.z), d = this.project(rect.x, 0, rect.z + rect.d);
    return Math.max(Math.hypot(a.sx - b.sx, a.sy - b.sy), Math.hypot(c.sx - d.sx, c.sy - d.sy));
  }

  get drawCalls(): number { return this.renderer.info.render.calls; }
}
