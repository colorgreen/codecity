// "Procesy": business processes traced from the code (docs/contract.md, "Use cases"). The list in the panel (a bottom
// sheet on phones), one process drawn on the map as a journey with numbered stops, previous/next stop and play.
import type { App } from './app';
import { toast } from '../ui/dom';
import { flyToBox } from './camera';
import type { UseCase } from '../logic/usecases';

const PLAY_MS = 2600;

export class UseCaseController {
  /** the panel shows the processes (the list, or the one chosen) */
  open = false;
  list: UseCase[] | null = null;
  loading = false;
  error: string | null = null;
  query = '';
  /** the process drawn on the map (with its roads) */
  current: UseCase | null = null;
  /** the stop the camera stands at (index into `current.steps`), -1 for the whole journey */
  stop = -1;
  playing = false;
  private timer = 0;
  private listKey = '';
  private full = new Map<string, UseCase>();
  private pendingId: string | null = null;

  constructor(private app: App) {
    // the stops' keys win over the camera's arrows while a process is shown
    window.addEventListener('keydown', (e) => this.key(e), true);
  }

  /** the server offers processes */
  get available(): boolean { return !!this.app.source.useCases && !this.app.hypothetical; }
  /** the process the scene draws */
  get shown(): UseCase | null { return this.open && !this.app.turnCtl.turn ? this.current : null; }
  /** `uc=` of the URL */
  get urlId(): string | null { return this.open ? this.current?.id ?? this.pendingId : null; }

  toggle(): void { if (this.open) this.close(); else this.show(); }

  /** Open the list (fetched once per project and map). */
  show(): void {
    const app = this.app;
    if (!this.available) return;
    if (app.tour.active) app.tour.leave();
    if (app.turnCtl.turn) app.turnCtl.clear();
    if (app.prefab.open) app.prefab.exit();
    this.open = true;
    app.sel = null;
    app.streetContext = null;
    app.panel.startMin = false;
    void this.loadList();
    app.sync();
  }

  close(sync = false): void {
    if (!this.open) return;
    this.open = false;
    this.current = null;
    this.stop = -1;
    this.pendingId = null;
    this.pause();
    if (sync) this.app.sync();
  }

  /** A new project or a new map: the processes are of another town. */
  reset(): void {
    this.close();
    this.list = null;
    this.listKey = '';
    this.full.clear();
    this.error = null;
  }

  /** Fetch the list without opening it (the search lists the processes too). */
  ensureList(): void { if (this.available) void this.loadList(); }

  private async loadList(): Promise<void> {
    const app = this.app, key = app.key, stamp = `${key}|${app.world?.project.sha ?? ''}`;
    if (this.listKey === stamp && (this.list || this.loading)) return;
    this.listKey = stamp;
    this.loading = true;
    this.error = null;
    try {
      const list = await app.source.useCases!(key);
      if (this.listKey !== stamp) return;
      this.list = list ?? [];
    } catch (e) {
      if (this.listKey !== stamp) return;
      this.error = (e as Error).message ?? String(e);
      this.listKey = '';
    } finally {
      if (this.listKey === stamp || this.listKey === '') this.loading = false;
    }
    if (this.open) app.sync();
  }

  /** Choose a process: fetch its roads, draw it, frame the whole journey. */
  async select(id: string): Promise<void> {
    const app = this.app, key = app.key;
    if (!this.open) this.show();
    this.pause();
    this.pendingId = id;
    let u = this.full.get(id);
    if (!u) {
      app.sync();
      try { u = await app.source.useCase!(key, id); } catch (e) {
        if (this.pendingId !== id) return;
        this.pendingId = null;
        toast('Nie udało się wczytać procesu: ' + ((e as Error).message ?? e), 'error');
        app.sync();
        return;
      }
      if (app.key !== key) return;
      this.full.set(id, u);
    }
    if (this.pendingId !== id || !this.open) return;
    this.pendingId = null;
    this.current = u;
    this.stop = -1;
    app.sel = null;
    app.streetContext = null;
    app.sync();
    this.flyAll();
  }

  /** Back from a process to the list. */
  backToList(): void {
    this.current = null;
    this.stop = -1;
    this.pause();
    this.app.sync();
  }

  /** Stand at stop `i` (from the list of steps or a number on the map); `card` opens the building's card. */
  goTo(i: number, card = false): void {
    const u = this.current;
    if (!u || i < 0 || i >= u.steps.length) return;
    this.stop = i;
    const s = u.steps[i];
    if (card && s.buildingId && this.app.idx?.building(s.buildingId)) this.app.select({ t: 'b', id: s.buildingId }, false);
    else this.app.sync();
    this.flyStop();
  }

  next(): void {
    const u = this.current;
    if (!u) return;
    if (this.stop >= u.steps.length - 1) { this.pause(); return; }
    this.goTo(this.stop + 1);
  }

  prev(): void { if (this.current && this.stop > 0) this.goTo(this.stop - 1); }

  play(): void {
    const u = this.current;
    if (!u || this.playing) return;
    this.playing = true;
    if (this.stop >= u.steps.length - 1) this.stop = -1;
    this.next();
    this.timer = window.setInterval(() => { if (this.playing) this.next(); }, this.app.reduced ? PLAY_MS * 1.5 : PLAY_MS);
    this.app.sync();
  }

  pause(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = 0;
    if (this.playing) { this.playing = false; if (this.open) this.app.sync(); }
  }

  togglePlay(): void { if (this.playing) this.pause(); else this.play(); }

  /** The deep link `uc=<id>` once the world is there. */
  openFromUrl(id: string | null): void { if (id && this.available) void this.select(id); }

  private boxOf(id: string | null | undefined): [number, number, number, number] | null {
    if (!id) return null;
    const b = this.app.idx?.building(id) ?? this.app.world?.resources.find((r) => r.id === id);
    return b ? [b.x, b.z, b.x + b.w, b.z + b.d] : null;
  }

  private flyAll(): void {
    const u = this.current;
    if (!u) return;
    const boxes = [...u.buildings, ...u.resources].map((id) => this.boxOf(id)).filter((b): b is [number, number, number, number] => !!b);
    for (const s of u.steps) for (const [x, z] of s.points) boxes.push([x, z, x, z]);
    if (!boxes.length) return;
    const x0 = Math.min(...boxes.map((b) => b[0])), z0 = Math.min(...boxes.map((b) => b[1]));
    const x1 = Math.max(...boxes.map((b) => b[2])), z1 = Math.max(...boxes.map((b) => b[3]));
    const pad = Math.max(8, Math.max(x1 - x0, z1 - z0) * 0.12);
    requestAnimationFrame(() => flyToBox(this.app, x0 - pad, z0 - pad, x1 + pad, z1 + pad, 50));
  }

  private flyStop(): void {
    const s = this.current?.steps[this.stop];
    if (!s) return;
    const at = (s.kind === 'read' || s.kind === 'write' || s.kind === 'external') && s.resourceId ? s.resourceId : s.buildingId;
    const box = this.boxOf(at);
    if (!box) return;
    // the leg that led here and the stop: the camera sees where the data came from
    const xs = [box[0], box[2]], zs = [box[1], box[3]];
    const pts = s.points.length > 1 ? [s.points[0]] : [];
    for (const [x, z] of pts) { xs.push(x); zs.push(z); }
    const x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs);
    const pad = Math.max(10, Math.max(x1 - x0, z1 - z0) * 0.25);
    requestAnimationFrame(() => flyToBox(this.app, x0 - pad, z0 - pad, x1 + pad, z1 + pad, 40));
  }

  private key(e: KeyboardEvent): void {
    if (!this.open || !this.current || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    if (document.querySelector('.modal-back')) return;
    const stop = () => { e.preventDefault(); e.stopImmediatePropagation(); };
    if (e.key === 'ArrowRight') { stop(); this.pause(); this.next(); }
    else if (e.key === 'ArrowLeft') { stop(); this.pause(); this.prev(); }
    else if (e.key === ' ') { stop(); this.togglePlay(); }
  }
}
