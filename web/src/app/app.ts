// Application controller: data loading, selection, camera targets and wiring of the UI parts.
import type { BuildingDetail, ProjectSummary, Street, World } from '../types';
import type { DataSource } from '../data/source';
import { Stage } from '../scene/stage';
import { currentTheme, prefersReducedMotion, type Theme } from '../scene/theme';
import { WorldIndex } from '../logic/worldIndex';
import { ghostRef } from '../logic/ghostStreets';
import { buildIndex, type SearchEntry } from '../logic/search';
import type { Lens } from '../logic/lens';
import { BubbleOverlay } from '../ui/bubbles';
import { LabelOverlay } from '../ui/labels';
import { Panel } from '../ui/panel';
import { Hud } from '../ui/hud';
import { ContextBar } from '../ui/contextBar';
import { SideList } from '../ui/sideList';
import { NavController } from './nav';
import { prList } from '../ui/lists/prList';
import type { SideListView } from '../ui/sideList';
import { toast } from '../ui/dom';
import { readUrl, writeUrl, type Sel } from './state';
import { syncScene } from './sceneSync';
import { TurnController } from './turn';
import { ChangeController } from './change';
import { showCard } from '../ui/cards/router';
import { CameraInput } from '../camera/input';
import { installShortcuts } from './shortcuts';
import { anchorsOf, centred, flyToSel, flyToBox, homeView, PRESETS } from './camera';
import { SelBar } from '../ui/selbar';
import { PrefabController } from './prefab';
import { installEscape } from './escape';
import { Latest } from '../logic/latest';
import { streetRequest } from './sceneSync';
import { InsightsController } from './insights';
import { AttentionOverlay, type Marker } from '../ui/attention';
import { WherePanel } from '../ui/where';
import { isInsightLens } from '../logic/lens';
import { openRefactorDialog } from '../ui/refactorDialog';
import { PlanController } from './plan';
import { ChronicleBar } from '../ui/chronicle';
import { MatrixPanel } from '../ui/matrix';
import { HelpOverlay } from '../ui/help';
import { MoveController } from './move';
import { SignOverlay } from '../ui/signs';
import { ClusterOverlay } from '../ui/changeClusters';
import { layoutMode, type Layout } from '../logic/layout';
import type { TurnView } from '../logic/after';
import { MODE_INFO, shownMode, type MapMode } from '../logic/mode';
import { readDepShow, writeDepShow, type DepGroup, type DepShow } from '../logic/deps';
import { LiveRefresh } from './live';
import { UseCaseController } from './usecases';
import { SearchExtras } from './searchExtras';
import { ProdController } from './prod';
import { FindingsController } from './findings';
import { WorkController } from './work';
import { AssessMarks } from './assessMarks';
import { clearNotices } from '../ui/bell';
import { OrdersController } from './orders';
import { SplitController } from './split';
import { ExpandController } from './expand';
import { AskController } from './ask';
import { QuestionController } from './questions';
import { WhatsNewController } from './whatsnew';
import { readAbsStyle, writeAbsStyle, type AbsStyleSetting } from '../logic/abstractions';
import { browserStore } from '../camera/prefs';
import { lensForQuality, readLayers, writeLayers, type MapLayer, type MapLayers } from '../logic/mapLayers';

export class App {
  stage: Stage;
  bubbles: BubbleOverlay;
  labels: LabelOverlay;
  panel: Panel;
  hud: Hud;
  /** one way back from every view that takes over the map: "← Mapa", Esc, the browser's Back (app/nav.ts) */
  nav: NavController;
  /** the context bar over the map while a view is on (ui/contextBar.ts) */
  bar: ContextBar;
  /** a list in the left column in place of "Gdzie patrzeć" (ui/sideList.ts) */
  side: SideList;
  /** "Pull requesty" in the left column */
  prList: SideListView;
  turnCtl: TurnController;
  /** the change card: what a change of one file does, its diff and the walk through the turn's changes */
  changeCtl: ChangeController;
  input: CameraInput;
  projects: ProjectSummary[] = [];
  key = '';
  world: World | null = null;
  idx: WorldIndex | null = null;
  searchIndex: SearchEntry[] = [];
  /** classes, functions and use cases for the search (fetched on its first focus) */
  searchExtras = new SearchExtras(this);
  /** a class or function picked in the search: its building's card offers its code at that line */
  codeAt: { buildingId: string; line: number; name: string } | null = null;
  lens: Lens = 'kind';
  /** the owner picked a lens himself: switching "Jakość kodu" on does not switch it to "Krytyczność" */
  lensChosen = false;
  insights: InsightsController;
  plan: PlanController;
  /** "Procesy": business processes traced from the code */
  usecases: UseCaseController;
  chronicle: ChronicleBar;
  matrix: MatrixPanel;
  help: HelpOverlay;
  move: MoveController;
  signs: SignOverlay;
  /** change badges of a turn for the far view (under the signs) */
  clusters: ClusterOverlay;
  attention: AttentionOverlay;
  where: WherePanel;
  /** live refresh: the revision of the open project, long-polled (app/live.ts) */
  live: LiveRefresh;
  /** prod mode: chosen actions carried out by Friday through its API (app/prod.ts) */
  prod: ProdController;
  /** "Zgłoś do Friday": a written or dictated request with the context of the map (app/ask.ts) */
  ask: AskController;
  /** "Zapytaj o ten element": questions to Friday about the code */
  questions: QuestionController;
  whatsnew: WhatsNewController;
  sel: Sel | null = null;
  details = new Map<string, BuildingDetail>();
  /** the building, estate, shape, event or flow whose streets are shown (kept while one of its streets is selected) */
  streetContext: Sel | null = null;
  /** streets of the context, fetched from the server; answers to older contexts are dropped */
  streetLoader = new Latest<Street[]>();
  /** the flow whose streets the owner asked for ("Pokaż ulice" on the flow card) */
  flowStreets: string | null = null;
  /** the map the owner chose: "Plan" (dependencies) or "Ruch" (data in motion); see `shown` for what is drawn */
  mode: MapMode = readUrl().mode ?? 'plan';
  /** the map drawn now: a turn (a PR) is a change of the plan, so it always shows the plan */
  get shown(): MapMode { return shownMode(this.mode, !!this.turnCtl?.turn); }
  /**
   * Map layers, all off by default and remembered in the browser for all projects (logic/mapLayers.ts): "Jakość kodu",
   * "Zależności", "Praca agentów". `flows` is the "Między osiedlami" switch inside "Zależności" (not remembered).
   */
  layers: MapLayers & { flows: boolean } = { ...readLayers(browserStore()), flows: true };
  setLayer(l: MapLayer, on: boolean): void {
    if (this.layers[l] === on) return;
    this.layers = { ...this.layers, [l]: on };
    writeLayers(browserStore(), { quality: this.layers.quality, deps: this.layers.deps, agents: this.layers.agents, foreign: this.layers.foreign });
    if (l === 'foreign' && !on) {
      // the card of somebody else's PR or question goes with the layer
      const sel = this.sel, it = sel?.t === 'dec' ? this.insights.decisions.get(sel.id) : sel?.t === 'site' ? this.insights.sites.get(sel.id) : undefined;
      if (it?.foreign) this.sel = null;
    }
    if (l === 'quality') {
      // "Jakość kodu" brings the criticality colouring (unless another lens was picked) and takes it away again
      if (this.insights.available || !on) this.lens = lensForQuality(on, this.lens);
      // a selection of a hidden thing (a smell) goes with the layer
      const sel = this.sel;
      if (!on && (sel?.t === 'sm' || (sel?.t === 'ev' && this.turnCtl.turn?.events.find((e) => e.id === sel.id)?.source === 'smell'))) { this.sel = null; this.streetContext = null; }
    }
    this.sync();
  }
  /** the dependency groups of a selected building or estate drawn on the map (the toggles in the top bar), persisted */
  depShow: DepShow = readDepShow(browserStore());
  setDepShown(g: DepGroup, on: boolean): void { if (this.depShow[g] === on) return; this.depShow = { ...this.depShow, [g]: on }; writeDepShow(browserStore(), this.depShow); this.sync(); }
  /** how abstractions are drawn ("Sterowanie": Automatycznie / Brama / Krzyż targowy / Szkic), persisted */
  absStyle: AbsStyleSetting = readAbsStyle(browserStore());
  setAbsStyle(v: AbsStyleSetting): void {
    if (v === this.absStyle) return;
    this.absStyle = v;
    writeAbsStyle(browserStore(), v);
    if (this.world) this.stage.setAbstractionStyle(v, this.world, this.theme);
    this.sync();
  }
  /** routes highlighted now (indices into world.routes) */
  focusRoutes: number[] = [];
  /** the estate whose entrances from outside are lit (the boundary line of its card) */
  boundaryFocus: string | null = null;
  toggleBoundary(areaId: string): void { this.boundaryFocus = this.boundaryFocus === areaId ? null : areaId; this.sync(); }
  /** a rescan is running */
  rescanning = false;
  /** id of the route whose first cart the camera follows */
  follow: string | null = null;
  selbar: SelBar;
  findings: FindingsController;
  /** work ordered here on buildings (marks on the map, a line on the card) */
  work: WorkController;
  /** the bubbles over assessed buildings: how many proposals still wait */
  marks: AssessMarks;
  /** "Zlecenia": what was ordered from Friday, and the news about it */
  orders: OrdersController;
  /** the estate split: "Podziel osiedle" and the plan view (app/split.ts) */
  split: SplitController;
  /** "Zaproponuj rozbudowę": an estate takes its annexes in (app/expand.ts) */
  expand: ExpandController;
  prefab: PrefabController;
  theme: Theme = currentTheme();
  reduced = prefersReducedMotion();
  /** set by cards that need traffic on a specific route list */
  extraRoutes: number[] = [];
  /** arrangement of the UI for the window (logic/layout.ts) */
  layout: Layout = layoutMode(window.innerWidth, window.innerHeight);
  /** phones and tablets: compact top bar, sheets instead of side panels */
  get compact(): boolean { return this.layout !== 'desktop'; }

  constructor(root: HTMLElement, public source: DataSource, public notice: string | null) {
    const sceneHost = root.querySelector<HTMLElement>('.scene')!;
    this.applyLayout();
    this.stage = new Stage(sceneHost, () => this.reduced, () => this.compact);
    this.stage.absSetting = this.absStyle;
    this.labels = new LabelOverlay(sceneHost, this.stage);
    this.bubbles = new BubbleOverlay(sceneHost, this.stage, () => this.idx);
    this.clusters = new ClusterOverlay(sceneHost, this.stage);
    this.signs = new SignOverlay(sceneHost, this.stage);
    this.attention = new AttentionOverlay(sceneHost, this.stage);
    this.nav = new NavController(this);
    this.plan = new PlanController(this);
    this.insights = new InsightsController(this);
    this.panel = new Panel(root);
    this.hud = new Hud(root, this);
    this.prod = new ProdController(root, this);
    this.ask = new AskController(this);
    this.questions = new QuestionController(root, this);
    this.panel.onAsk = () => this.questions.open();
    this.findings = new FindingsController(this);
    this.work = new WorkController(this);
    this.marks = new AssessMarks(this);
    this.orders = new OrdersController(this);
    this.split = new SplitController(this);
    this.expand = new ExpandController(this);
    this.whatsnew = new WhatsNewController(this);
    this.bar = new ContextBar(root, this);
    this.turnCtl = new TurnController(this);
    this.changeCtl = new ChangeController(this);
    this.selbar = new SelBar(root, this);
    this.prefab = new PrefabController(root, this);
    this.where = new WherePanel(root, this);
    this.side = new SideList(root, this);
    this.prList = prList(this);
    this.usecases = new UseCaseController(this);
    this.chronicle = new ChronicleBar(root, this);
    this.matrix = new MatrixPanel(root, this);
    this.help = new HelpOverlay(root, this);
    this.move = new MoveController(root, this);
    root.querySelector('.corner-row')?.append(this.help.button);
    this.live = new LiveRefresh(root, this);
    // a PR's marker opens its review (the same view as a row of "Pull requesty")
    this.attention.onPick = (m) => { if (m.kind === 'assess') this.marks.open(m.sel.id); else if (m.sel.t === 'site') void this.openPr(m.sel.id); else this.select(m.sel); };
    this.attention.onMore = (ms) => this.flyToMarkers(ms);
    this.attention.onHover = (m) => this.hoverMarker(m ? m.sel : null);
    this.panel.onClose = () => this.closePanel();
    this.panel.onShow = () => this.showOnMap();
    this.panel.onResize = () => this.stage.wake();
    this.labels.onPick = (id) => this.select({ t: 'a', id });
    this.labels.onPickResource = (id) => this.select({ t: 'rs', id });
    this.bubbles.onPick = (b) => this.select({ t: b.ref.type === 'event' ? 'ev' : 'sm', id: b.ref.id });
    this.bubbles.onGroup = (items) => this.select({ t: 'grp', id: items[0].id, ids: items.map((i) => i.ref.type + ':' + i.ref.id) });
    this.stage.onView.push(() => {
      this.bubbles.update();
      this.attention.update();
      this.signs.update();
      this.placeClusters();
      this.labels.update([...this.bubbles.rects, ...this.attention.rects, ...this.signs.rects]);
      this.hud.updateCompass();
    });
    this.clusters.onPick = (c) => flyToBox(this, c.rect.x, c.rect.z, c.rect.x + c.rect.w, c.rect.z + c.rect.d, 40);
    this.signs.onGroupPick = ([x0, z0, x1, z1]) => flyToBox(this, x0, z0, x1, z1, 20);
    this.stage.onTick.push(() => this.followTick());
    // a new road scale moved the traffic lanes: the carts follow (on the next frame, outside the render)
    this.stage.onLanes.push(() => { if (this.world && this.shown === 'ruch') requestAnimationFrame(() => this.sync()); });
    this.input = new CameraInput(this.stage.renderer.domElement, this.stage.rig, {
      click: (x, y) => this.clickAt(x, y, false),
      dblclick: (x, y) => this.clickAt(x, y, true),
      home: () => this.preset('land'),
      manual: () => { if (this.follow !== null) { this.follow = null; this.hud.render(); } },
      wake: () => this.stage.wake(),
      hover: (x, y) => this.hoverAt(x, y),
    });
    this.stage.onTick.push((dt) => { this.input.update(dt); return this.input.active; });
    installShortcuts(this);
    installEscape(this);
    window.addEventListener('resize', () => {
      const next = layoutMode(window.innerWidth, window.innerHeight);
      if (next === this.layout) return;
      this.layout = next;
      this.applyLayout();
      this.stage.resize();
      this.where.onLayout();
      this.sync();
    });
    const mq = (q: string, f: () => void) => matchMedia(q).addEventListener?.('change', f);
    mq('(prefers-color-scheme: dark)', () => { this.theme = currentTheme(); if (this.world) this.rebuildScene(); });
    mq('(prefers-reduced-motion: reduce)', () => { this.reduced = prefersReducedMotion(); this.sync(); });
  }

  /** Body classes the CSS arranges the UI by: `lay-desktop|lay-sheet|lay-land`, and `compact` for both small ones. */
  private applyLayout(): void {
    const b = document.body.classList;
    for (const l of ['desktop', 'sheet', 'land']) b.toggle('lay-' + l, this.layout === l);
    b.toggle('compact', this.compact);
  }

  async start(): Promise<void> {
    const url = readUrl();
    this.hud.setLoading('Wczytuję projekty…');
    this.projects = await this.source.projects();
    if (!this.projects.length) throw new Error('Serwer nie zna żadnego projektu (sprawdź local/config.toml).');
    const key = this.projects.some((p) => p.key === url.project) ? url.project! : this.projects[0].key;
    await this.loadProject(key, url.sel, url.pr, url.inside ?? null, url.view ?? 'przed');
    if (!url.pr && !url.inside) this.usecases.openFromUrl(url.uc ?? null, 'deep');
  }

  /** The browser's Forward onto a view's URL (app/nav.ts): open it again on the history entry that is already there. */
  async openFromUrl(): Promise<void> {
    const url = readUrl();
    if (url.project && url.project !== this.key) return;
    if (url.pr) await this.turnCtl.open(url.pr, url.view ?? 'przed', 'have').catch((e) => toast(String(e.message ?? e), 'error'));
    else if (url.uc) this.usecases.openFromUrl(url.uc, 'have');
  }

  /** "Pull requesty" in the top bar: the list in the left column, or back to "Gdzie patrzeć". */
  togglePrList(): void { this.side.toggle(this.prList); }

  /** Open a PR's review (a marker, a row, a card's button). */
  async openPr(prId: string): Promise<void> {
    try { await this.turnCtl.open(prId); } catch (e) { toast('Nie udało się otworzyć przeglądu PR-a: ' + ((e as Error).message ?? e), 'error'); }
  }

  async loadProject(key: string, sel: Sel | null = null, pr: string | null = null, inside: string | null = null, view: TurnView = 'przed'): Promise<void> {
    if (this.prefab.open) this.prefab.exit();
    this.prefab.clear();
    // every view of the old project goes without bringing its map back
    this.nav.reset();
    this.side.close(false);
    this.usecases.reset();
    this.chronicle.reset();
    this.matrix.close();
    this.hud.setLoading('Wczytuję mapę…');
    this.key = key;
    this.turnCtl.clear();
    this.changeCtl.clear();
    this.sel = null;
    this.boundaryFocus = null;
    this.streetContext = null;
    this.flowStreets = null;
    this.streetLoader.reset();
    this.details.clear();
    this.findings.reset();
    this.work.clear();
    this.orders.clear();
    this.marks.clear();
    this.questions.clear();
    clearNotices();
    this.split.reset();
    const world = await this.source.world(key);
    this.world = world;
    this.idx = new WorldIndex(world);
    this.searchIndex = buildIndex(world);
    this.rebuildScene();
    this.stage.rig.flyTo(this.stage.rig.home(), true);
    this.whereShown = false;
    this.insights.start();
    void this.work.load();
    void this.orders.load();
    void this.marks.load();
    void this.prod.load(key);
    this.hud.setLoading(null);
    this.hud.render();
    if (pr) await this.turnCtl.open(pr, view, 'deep').catch((e) => toast(String(e.message ?? e), 'error'));
    if (sel) this.select(sel, true);
    // a deep link to a decision or a site has no place until the insights arrive: fly then
    this.pendingFly = sel && (sel.t === 'dec' || sel.t === 'site') ? sel : null;
    this.sync();
    if (inside && this.idx.building(inside)) void this.prefab.enter(inside, true);
    this.help.firstRun();
    this.whatsnew.start();
    this.live.start(key);
  }
  private pendingFly: Sel | null = null;

  rebuildScene(): void {
    if (!this.world) return;
    this.stage.load(this.world, this.theme);
    this.labels.set(this.world);
    document.documentElement.dataset.theme = this.theme.name;
    this.sync();
  }

  /**
   * Show another world in place of the current one, keeping the camera (a refactor proposal's "Przed | Po"; the same
   * path as the reload after a move). The selection is dropped: its ids belong to the other world.
   */
  swapWorld(world: World, sync = true): void {
    const view = { ...this.stage.rig.cur };
    this.world = world;
    this.idx = new WorldIndex(world);
    this.searchIndex = buildIndex(world);
    this.details.clear();
    this.streetLoader.reset();
    this.sel = null;
    this.streetContext = null;
    this.flowStreets = null;
    this.follow = null;
    if (sync) this.rebuildScene();
    else { this.stage.load(world, this.theme); this.labels.set(world); }
    this.stage.rig.flyTo(view, true);
  }

  /**
   * A newer world of the same project (live refresh, app/live.ts): the camera, the selection (the caller drops it
   * when it is gone), the mode, the lens and the open card stay; the prefab view of a vanished building closes.
   */
  replaceWorldLive(world: World): void {
    const view = { ...this.stage.rig.cur };
    this.world = world;
    this.idx = new WorldIndex(world);
    this.searchIndex = buildIndex(world);
    this.details.clear();
    this.findings.reset();
    this.streetLoader.reset();
    if (this.prefab.open && !this.idx.building(this.prefab.buildingId!)) this.prefab.exit();
    this.rebuildScene();
    this.stage.rig.flyTo(view, true);
    if (this.sel?.t === 'b' && this.idx.building(this.sel.id)) void this.loadDetail(this.sel.id);
  }

  get fixtureMode(): boolean { return this.source.mode === 'fixture'; }

  /** Change badges keep clear of the warnings; the markers of a badge's estate step back. */
  private placeClusters(): void { if (this.stage.changes?.setHidden(this.clusters.update(this.signs.rects))) this.stage.wake(); }

  sync(): void {
    if (!this.world || !this.idx) return;
    syncScene(this);
    // the camera does not move when a PR opens: its badges are placed here, not by the next change of the view
    this.placeClusters();
    this.labels.selected = this.sel?.t === 'a' ? this.sel.id : null;
    this.labels.update([...this.bubbles.rects, ...this.attention.rects, ...this.signs.rects]);
    showCard(this);
    this.panel.canAsk = !!this.questions.here();
    this.panel.canShow = !!this.sel && this.canShowOnMap;
    this.where.render();
    this.chronicle.render();
    this.matrix.render();
    this.hud.render();
    this.side.render();
    this.bar.render();
    this.selbar.render();
    this.prefab.render();
    this.prod.render();
    this.writeUrlNow();
    this.stage.wake();
  }

  /** The URL of what is on screen now (replaces the current history entry). */
  writeUrlNow(): void {
    writeUrl({ project: this.key, pr: this.nav.is('pr') ? this.turnCtl.turn?.pr.id ?? null : null, sel: this.sel, fixture: readUrl().fixture, inside: this.prefab.buildingId, mode: this.mode,
      view: this.turnCtl.view, uc: this.usecases.urlId });
  }

  /** Switch between the two maps. In a turn the plan stays (a PR changes the plan); the choice applies after it. */
  setMode(mode: MapMode): void {
    if (this.turnCtl.turn && mode === 'ruch') { toast('PR pokazuje się zawsze na planie. Wróć do mapy, żeby zobaczyć ruch.'); return; }
    if (mode === this.mode) return;
    this.mode = mode;
    // a selection that only lives on the other map is dropped
    if (this.sel && ((mode === 'plan' && this.sel.t === 'tr') || (mode === 'ruch' && this.sel.t === 'fl'))) { this.sel = null; this.streetContext = null; }
    if (mode === 'ruch') this.flowStreets = null;
    this.follow = null;
    toast(MODE_INFO[mode].title.replace(/ \(T\)$/, ''));
    this.sync();
  }

  /** Select and show the card. The camera stays where the owner put it: `fly` only for what he asked to be taken to (the
   *  search, a double click, the keys 1-9, "Pokaż na mapie"). */
  select(sel: Sel, fly = false): void {
    const isNew = this.sel?.t !== sel.t || this.sel?.id !== sel.id;
    if (isNew) this.boundaryFocus = null;
    if (this.codeAt && (sel.t !== 'b' || sel.id !== this.codeAt.buildingId)) this.codeAt = null;
    this.sel = sel;
    if (sel.t === 'b' || sel.t === 'a' || sel.t === 'sh' || sel.t === 'ev' || sel.t === 'fl') this.streetContext = sel;
    else if (sel.t !== 'st') this.streetContext = null;
    if (sel.t === 'fl' && this.flowStreets !== sel.id) this.flowStreets = null;
    this.extraRoutes = [];
    // on phones a new selection starts with the compact bar; the sheet opens on demand
    if (isNew) this.panel.startMin = false;
    if (sel.t === 'b') void this.loadDetail(sel.id);
    if (sel.t === 'st') for (const id of sel.ids ?? [sel.id]) { const r = this.idx?.roads.get(id); if (r) void this.loadDetail(r.to); }
    // lay the cards out first: the camera frames the subject into the part of the screen they leave free
    this.sync();
    if (fly) flyToSel(this, sel);
  }

  /** Fetch the streets of the selection context unless they are already there or on the way. */
  requestStreets(): void {
    // the town after a proposal exists only on the client: the server's streets are of today's town
    const req = this.hypothetical ? null : streetRequest(this);
    const key = this.key;
    this.streetLoader.want(req?.key ?? null,
      async () => {
        const lists = await Promise.all(req!.queries.map((q) => this.source.streets(key, q)));
        const seen = new Map<string, Street>();
        for (const s of lists.flat()) if (!seen.has(s.id)) seen.set(s.id, s);
        return [...seen.values()];
      },
      () => this.sync(),
      (e) => toast('Nie udało się wczytać ulic: ' + ((e as Error).message ?? e), 'error'));
  }

  /** Ask for the streets that make up a flow (button on the flow card). */
  showFlowStreets(flowId: string): void {
    this.flowStreets = flowId;
    if (this.sel?.t !== 'fl' || this.sel.id !== flowId) this.select({ t: 'fl', id: flowId }, false);
    else { this.streetContext = this.sel; this.sync(); }
  }

  /** Rescan the repository on the server, then reload the world keeping the camera and, if it still exists, the selection. */
  async rescan(): Promise<void> {
    if (!this.source.rescan || this.rescanning) return;
    this.rescanning = true;
    this.hud.render();
    try {
      const r = await this.source.rescan(this.key);
      if (r.changed) this.usecases.reset();
      const world = await this.source.world(this.key);
      this.projects = await this.source.projects().catch(() => this.projects);
      const sel = this.sel;
      this.world = world;
      this.idx = new WorldIndex(world);
      this.searchIndex = buildIndex(world);
      this.details.clear();
      this.findings.reset();
      this.prefab.clear();
      this.streetLoader.reset();
      this.rebuildScene();
      if (sel && !this.exists(sel)) this.deselect();
      void this.insights.load();
      void this.work.load();
      void this.orders.load();
      void this.marks.load();
      toast(r.changed ? `Przeliczono: ${(r.sha || world.project.sha).slice(0, 7)}` : 'Bez zmian od ostatniego skanu.');
    } catch (e) {
      toast('Nie udało się przeliczyć: ' + (e as Error).message, 'error');
    } finally {
      this.rescanning = false;
      this.hud.render();
    }
  }

  exists(s: Sel): boolean {
    const idx = this.idx!;
    switch (s.t) {
      case 'b': return !!idx.building(s.id);
      case 'a': return !!idx.area(s.id);
      case 'g': return idx.gates.has(s.id);
      case 'br': return idx.bridges.has(s.id);
      case 'rs': return this.world!.resources.some((r) => r.id === s.id);
      case 'ep': return idx.endpoints.has(s.id);
      case 'r': return !!idx.route(s.id);
      case 'st': return idx.roads.has(s.id);
      case 'fl': return this.world!.flows.some((f) => f.id === s.id);
      case 'tr': return this.world!.traffic.some((t) => t.id === s.id);
      case 'sh': return idx.shapes.has(s.id);
      case 'sm': return this.world!.smells.some((x) => x.id === s.id);
      case 'dec': return this.insights.decisions.has(s.id);
      case 'site': return this.insights.sites.has(s.id);
      case 'pd': return !!this.turnCtl.turn?.plan?.dependencies[Number(s.id)];
      case 'ch': return !!this.changeCtl.change(s.id);
      default: return true;
    }
  }

  deselect(): void {
    this.sel = null;
    this.codeAt = null;
    this.boundaryFocus = null;
    this.streetContext = null;
    this.follow = null;
    this.sync();
  }

  closePanel(): void {
    // the plan of a split is the view itself: closing its card leaves it (a building's card over it only closes)
    if (this.nav.is('split') && !this.sel) { this.split.close(); return; }
    if (this.nav.is('expand') && !this.sel) { this.expand.close(); return; }
    this.sel = null;
    this.boundaryFocus = null;
    this.streetContext = null;
    this.follow = null;
    this.turnCtl.panelDismissed = true;
    this.panel.hide();
    this.sync();
  }

  /** The scene shows a town that does not exist yet ("Po" of a refactor proposal): the server has no details of it. */
  get hypothetical(): boolean { return this.turnCtl.view === 'po' || !!this.world?.project.hypothetical; }

  async loadDetail(id: string): Promise<BuildingDetail | null> {
    const hit = this.details.get(id);
    if (hit) return hit;
    if (this.hypothetical) return null;
    try {
      const d = await this.source.building(this.key, id);
      this.details.set(id, d);
      if ((this.sel?.t === 'b' && this.sel.id === id) || this.sel?.t === 'st' || this.prefab.buildingId === id) this.sync();
      return d;
    } catch (e) {
      toast('Nie udało się wczytać budynku: ' + (e as Error).message, 'error');
      return null;
    }
  }

  private clickAt(x: number, y: number, dbl: boolean): void {
    // while an estate is being moved, a click or tap puts its ghost down
    if (this.move.active) { this.move.click(x, y); return; }
    const p = this.stage.pick(x, y);
    if (!p) return;
    // a change icon, a ghost building or a tinted annex: the change card (a double click on it changes nothing more)
    if (p.type === 'change') { this.changeCtl.select(p.path, dbl); return; }
    if (p.type === 'building') {
      if (dbl) { void this.prefab.enter(p.building.id); return; }
      this.select({ t: 'b', id: p.building.id }, false);
    } else if (p.type === 'gate') this.select({ t: 'g', id: p.gate.id }, dbl);
    // a bridge stands for its gate; a merged bridge opens its own card listing the gates it carries
    else if (p.type === 'resource') this.select({ t: 'rs', id: p.resource.id }, dbl);
    else if (p.type === 'bridge') this.select(p.bridge.gateIds.length === 1 ? { t: 'g', id: p.bridge.gateIds[0] } : { t: 'br', id: p.bridge.id }, dbl);
    else if (p.type === 'route') this.select({ t: 'r', id: p.route.id }, dbl);
    // a street of a new file has no import road on today's map: it leads to the file at its other end
    else if (p.type === 'street' && p.item.far) {
      if (this.idx?.building(p.item.far)) this.select({ t: 'b', id: p.item.far }, dbl);
      else this.changeCtl.select(p.item.far.slice(ghostRef('').length), dbl);
    } else if (p.type === 'street') this.select({ t: 'st', id: p.item.roadIds[0] ?? p.item.id, ids: p.item.roadIds.length > 1 ? p.item.roadIds : undefined }, dbl);
    else if (p.type === 'flow') this.select({ t: 'fl', id: p.flow.id }, dbl);
    else if (p.type === 'traffic') this.select({ t: 'tr', id: p.traffic.id }, dbl);
    else if (p.type === 'segment') {
      // a road segment stands for the busiest highlighted route on it, or else any route on it
      const r = this.routeOnSegment(p.segId);
      if (r) this.select({ t: 'r', id: r }, dbl);
      else if (this.sel) this.deselect();
    }
    else if (p.type === 'area') this.select({ t: 'a', id: p.areaId }, dbl);
    else if (dbl) flyToBox(this, p.point.x - 30, p.point.z - 30, p.point.x + 30, p.point.z + 30);
    else if (this.sel) this.deselect();
  }

  /** A route riding a segment: a highlighted one first. */
  routeOnSegment(segId: string, focusOnly = false): string | null {
    const net = this.stage.netIdx, routes = this.world!.routes;
    for (const ri of this.focusRoutes) if (net.routeSegments(routes[ri]).includes(segId)) return routes[ri].id;
    if (focusOnly) return null;
    return routes.find((r) => net.routeSegments(r).includes(segId))?.id ?? null;
  }

  private hoverTimer = 0;
  private trafficHover = false;
  private hoverPos: { x: number; y: number } | null = null;
  /** Hover highlight of the building, road or street under the mouse, throttled (raycasts are not free on big worlds). */
  private hoverAt(x: number, y: number): void {
    if (this.move.active) { this.move.hover(x, y); return; }
    this.hoverPos = { x, y };
    if (this.hoverTimer) return;
    this.hoverTimer = window.setTimeout(() => {
      this.hoverTimer = 0;
      if (!this.world || !this.hoverPos || this.input.active || this.prefab.open) return;
      const h = this.stage.pickHover(this.hoverPos.x, this.hoverPos.y);
      const a = this.stage.buildings.setHover(h?.type === 'building' ? h.bi : -1);
      const c = this.stage.streets.setHover(h?.type === 'street' ? h.id : null);
      const d = this.stage.flows.setHover(h?.type === 'flow' ? h.id : null) || (h?.type === 'traffic') !== this.trafficHover;
      this.trafficHover = h?.type === 'traffic';
      // a road under the pointer lights up the highlighted route riding it
      const rid = h?.type === 'segment' ? this.routeOnSegment(h.id, true) : null;
      const r = rid ? this.idx!.route(rid) : undefined;
      const b = this.stage.network.setHover(r ? r.id : null, r ? this.stage.netIdx.routeSegments(r) : []);
      const cursor = h && (h.type !== 'segment' || r) ? 'pointer' : '';
      const el = this.stage.renderer.domElement;
      if (el.style.cursor !== cursor) el.style.cursor = cursor;
      if (a || b || c || d) this.stage.wake();
    }, 70);
  }

  /** New insights arrived (or the server has none): pick the default lens once, redraw. */
  onInsights(): void {
    const has = this.insights.available;
    const first = has && !this.whereShown;
    this.whereShown = has;
    // the criticality colouring belongs to "Jakość kodu": insights alone keep the neutral lens
    if (has && this.layers.quality && !this.lensChosen && this.lens === 'kind') this.lens = 'critical';
    if (!has && isInsightLens(this.lens)) this.lens = 'kind';
    // a selected decision or site that is gone (answered, merged) closes its card
    if (this.sel && (this.sel.t === 'dec' || this.sel.t === 'site') && !this.exists(this.sel)) this.sel = null;
    this.sync();
    const pending = this.pendingFly;
    if (pending && has) {
      this.pendingFly = null;
      if (this.sel?.t === pending.t && this.sel.id === pending.id && this.exists(pending)) { flyToSel(this, pending); return; }
    }
    // the panel appeared on the left: frame the land again into the free part of the screen (on opening the project only)
    if (first && !this.sel && !this.turnCtl.turn) this.stage.rig.flyTo(homeView(this), true);
  }
  private whereShown = false;

  setLens(l: Lens): void {
    // the criticality colours are part of "Jakość kodu": picking them switches the layer on
    if (l === 'critical' && !this.layers.quality) this.setLayer('quality', true);
    this.lens = l;
    this.lensChosen = true;
    this.sync();
  }

  /** Hover from the "Gdzie patrzeć" panel or a marker: outline the place on the map and lift its marker. */
  hoverMarker(sel: Sel | null): void {
    const id = sel ? (sel.t === 'a' ? 'a:' : sel.t === 'b' ? 'as:' : sel.t === 'dec' ? 'dec:' : 'site:') + sel.id : null;
    this.attention.highlight(id);
    let area: string | null = null;
    if (sel?.t === 'a') area = sel.id;
    else if (sel?.t === 'dec') area = this.insights.decisions.get(sel.id)?.areaIds[0] ?? null;
    else if (sel?.t === 'site') area = this.insights.sites.get(sel.id)?.areaIds[0] ?? null;
    if (sel) this.stage.areas.select(area);
    else this.sync();
    this.stage.wake();
  }

  /** "+N" chip: fly so the collapsed markers stand apart. */
  flyToMarkers(ms: Marker[]): void {
    const xs = ms.flatMap((m) => (m.rect ? [m.rect.x, m.rect.x + m.rect.w] : [m.x - 6, m.x + 6]));
    const zs = ms.flatMap((m) => (m.rect ? [m.rect.z, m.rect.z + m.rect.d] : [m.z - 6, m.z + 6]));
    flyToBox(this, Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs), 30);
  }

  /** "Pokaż na mapie": the camera goes to the selection, without one to what the open view is about. */
  showOnMap(): void { if (this.sel && anchorsOf(this, this.sel).length) flyToSel(this, this.sel); else this.nav.showAll(); }
  get canShowOnMap(): boolean { return !!this.idx && (this.sel ? anchorsOf(this, this.sel).length > 0 : this.nav.canShow); }

  /** Jump to the n-th ranked estate (keys 1..9 with "Jakość kodu", and the panel). */
  jumpToRank(areaId: string): void { this.select({ t: 'a', id: areaId }, true); }

  orderRefactor(areaId: string): void { void openRefactorDialog(this, areaId); }

  preset(id: keyof typeof PRESETS): void {
    this.follow = null;
    PRESETS[id](this);
    this.stage.wake();
  }

  private followTick(): boolean {
    if (this.follow === null || !this.world || this.prefab.open) return false;
    const pos = this.stage.carts.firstOn(this.follow);
    if (!pos) return false;
    const r = this.stage.rig;
    r.goal = r.clamp(centred(this, { ...r.goal, tx: pos.x, tz: pos.z }));
    return true;
  }

  startFollow(routeId: string): void {
    this.follow = routeId;
    const r = this.stage.rig;
    r.flyTo({ r: 70, pitch: Math.max(r.cur.pitch, 0.95) }, this.reduced);
    this.sync();
  }
}
