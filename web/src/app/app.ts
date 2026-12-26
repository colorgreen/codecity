// Application controller: data loading, selection, camera targets and wiring of the UI parts.
import type { BuildingDetail, ProjectSummary, World } from '../types';
import type { DataSource } from '../data/source';
import { Stage } from '../scene/stage';
import { currentTheme, prefersReducedMotion, type Theme } from '../scene/theme';
import { WorldIndex } from '../logic/worldIndex';
import { buildIndex, type SearchEntry } from '../logic/search';
import type { Lens } from '../logic/lens';
import { BubbleOverlay } from '../ui/bubbles';
import { LabelOverlay } from '../ui/labels';
import { Panel } from '../ui/panel';
import { Hud } from '../ui/hud';
import { TurnBar } from '../ui/turnbar';
import { toast } from '../ui/dom';
import { readUrl, writeUrl, type Sel } from './state';
import { syncScene } from './sceneSync';
import { TurnController } from './turn';
import { showCard } from '../ui/cards/router';
import { CameraInput } from '../camera/input';
import { installShortcuts } from './shortcuts';
import { flyToSel, flyToBox, PRESETS } from './camera';

export class App {
  stage: Stage;
  bubbles: BubbleOverlay;
  labels: LabelOverlay;
  panel: Panel;
  hud: Hud;
  turnbar: TurnBar;
  turnCtl: TurnController;
  input: CameraInput;
  projects: ProjectSummary[] = [];
  key = '';
  world: World | null = null;
  idx: WorldIndex | null = null;
  searchIndex: SearchEntry[] = [];
  lens: Lens = 'kind';
  sel: Sel | null = null;
  details = new Map<string, BuildingDetail>();
  streets = false;
  follow: number | null = null;
  theme: Theme = currentTheme();
  reduced = prefersReducedMotion();
  /** set by cards that need traffic on a specific route list */
  extraRoutes: number[] = [];

  constructor(root: HTMLElement, public source: DataSource, public notice: string | null) {
    const sceneHost = root.querySelector<HTMLElement>('.scene')!;
    this.stage = new Stage(sceneHost, () => this.reduced);
    this.labels = new LabelOverlay(sceneHost, this.stage);
    this.bubbles = new BubbleOverlay(sceneHost, this.stage, () => this.idx);
    this.panel = new Panel(root);
    this.hud = new Hud(root, this);
    this.turnbar = new TurnBar(root, this);
    this.turnCtl = new TurnController(this);
    this.panel.onClose = () => this.closePanel();
    this.bubbles.onPick = (b) => this.select({ t: b.ref.type === 'event' ? 'ev' : 'sm', id: b.ref.id });
    this.bubbles.onGroup = (items) => this.select({ t: 'grp', id: items[0].id, ids: items.map((i) => i.ref.type + ':' + i.ref.id) });
    this.stage.onView.push(() => { this.bubbles.update(); this.labels.update(this.bubbles.rects); this.hud.updateCompass(); });
    this.stage.onTick.push(() => this.followTick());
    this.input = new CameraInput(this.stage.renderer.domElement, this.stage.rig, {
      click: (x, y) => this.clickAt(x, y, false),
      dblclick: (x, y) => this.clickAt(x, y, true),
      home: () => this.preset('land'),
      escape: () => (this.sel ? this.deselect() : this.closePanel()),
      manual: () => { if (this.follow !== null) { this.follow = null; this.hud.render(); } },
      wake: () => this.stage.wake(),
      hover: (x, y) => this.hoverAt(x, y),
    });
    this.stage.onTick.push((dt) => { this.input.update(dt); return this.input.active; });
    installShortcuts(this);
    const mq = (q: string, f: () => void) => matchMedia(q).addEventListener?.('change', f);
    mq('(prefers-color-scheme: dark)', () => { this.theme = currentTheme(); if (this.world) this.rebuildScene(); });
    mq('(prefers-reduced-motion: reduce)', () => { this.reduced = prefersReducedMotion(); this.sync(); });
  }

  async start(): Promise<void> {
    const url = readUrl();
    this.hud.setLoading('Wczytuję projekty…');
    this.projects = await this.source.projects();
    if (!this.projects.length) throw new Error('Serwer nie zna żadnego projektu (sprawdź local/config.toml).');
    const key = this.projects.some((p) => p.key === url.project) ? url.project! : this.projects[0].key;
    await this.loadProject(key, url.sel, url.pr);
  }

  async loadProject(key: string, sel: Sel | null = null, pr: string | null = null): Promise<void> {
    this.hud.setLoading('Wczytuję mapę…');
    this.key = key;
    this.turnCtl.clear();
    this.sel = null;
    this.details.clear();
    const world = await this.source.world(key);
    this.world = world;
    this.idx = new WorldIndex(world);
    this.searchIndex = buildIndex(world);
    this.rebuildScene();
    this.stage.rig.flyTo(this.stage.rig.home(), true);
    this.hud.setLoading(null);
    this.hud.render();
    if (pr) await this.turnCtl.open(pr, true).catch((e) => toast(String(e.message ?? e), 'error'));
    if (sel) this.select(sel, true);
    this.sync();
  }

  rebuildScene(): void {
    if (!this.world) return;
    this.stage.load(this.world, this.theme);
    this.labels.set(this.world);
    document.documentElement.dataset.theme = this.theme.name;
    this.sync();
  }

  get fixtureMode(): boolean { return this.source.mode === 'fixture'; }

  sync(): void {
    if (!this.world || !this.idx) return;
    syncScene(this);
    this.labels.update(this.bubbles.rects);
    showCard(this);
    this.hud.render();
    this.turnbar.render();
    writeUrl({ project: this.key, pr: this.turnCtl.turn?.pr.id ?? null, sel: this.sel, fixture: readUrl().fixture });
    this.stage.wake();
  }

  select(sel: Sel, fly = true): void {
    this.sel = sel;
    this.streets = false;
    this.extraRoutes = [];
    if (sel.t === 'b') void this.loadDetail(sel.id);
    if (fly) flyToSel(this, sel);
    this.sync();
  }

  deselect(): void {
    this.sel = null;
    this.streets = false;
    this.follow = null;
    this.sync();
  }

  closePanel(): void {
    this.sel = null;
    this.follow = null;
    this.turnCtl.panelDismissed = true;
    this.panel.hide();
    this.sync();
  }

  async loadDetail(id: string): Promise<BuildingDetail | null> {
    const hit = this.details.get(id);
    if (hit) return hit;
    try {
      const d = await this.source.building(this.key, id);
      this.details.set(id, d);
      if (this.sel?.t === 'b' && this.sel.id === id) this.sync();
      return d;
    } catch (e) {
      toast('Nie udało się wczytać budynku: ' + (e as Error).message, 'error');
      return null;
    }
  }

  private clickAt(x: number, y: number, dbl: boolean): void {
    const p = this.stage.pick(x, y);
    if (!p) return;
    if (p.type === 'building') this.select({ t: 'b', id: p.building.id }, dbl);
    else if (p.type === 'gate') this.select({ t: 'g', id: p.gate.id }, dbl);
    else if (p.type === 'route') this.select({ t: 'r', id: p.route.id }, dbl);
    else if (dbl) flyToBox(this, p.point.x - 30, p.point.z - 30, p.point.x + 30, p.point.z + 30);
    else if (this.sel) this.deselect();
  }

  private hoverTimer = 0;
  private hoverPos: { x: number; y: number } | null = null;
  /** Hover highlight of the building under the mouse, throttled (raycasts are not free on big worlds). */
  private hoverAt(x: number, y: number): void {
    this.hoverPos = { x, y };
    if (this.hoverTimer) return;
    this.hoverTimer = window.setTimeout(() => {
      this.hoverTimer = 0;
      if (!this.world || !this.hoverPos || this.input.active) return;
      const bi = this.stage.pickBuilding(this.hoverPos.x, this.hoverPos.y);
      if (this.stage.buildings.setHover(bi)) {
        this.stage.renderer.domElement.style.cursor = bi >= 0 ? 'pointer' : '';
        this.stage.wake();
      }
    }, 90);
  }

  preset(id: keyof typeof PRESETS): void {
    this.follow = null;
    PRESETS[id](this);
    this.stage.wake();
  }

  private followTick(): boolean {
    if (this.follow === null || !this.world) return false;
    const pos = this.stage.carts.firstOn(this.follow);
    if (!pos) return false;
    const r = this.stage.rig;
    r.goal = r.clamp({ ...r.goal, tx: pos.x, tz: pos.z });
    return true;
  }

  startFollow(ri: number): void {
    this.follow = ri;
    const r = this.stage.rig;
    r.flyTo({ r: 70, pitch: Math.max(r.cur.pitch, 0.95) }, this.reduced);
    this.sync();
  }
}
