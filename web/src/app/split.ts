// The estate split (docs/contract.md, "Estate split: a package plan from Friday"): "Podziel osiedle" on an estate's
// card orders Friday's plan of smaller estates (or opens the one there is), the plan view takes over the map through
// the navigation (app/nav.ts: one context bar with "← Mapa" and "Przed | Po"), the owner decides per row and orders a
// new version or approves the plan (one issue per estate, in step order). Code City never calls a model: everything
// goes through its server to Friday's HTTP API.
import type { App } from './app';
import type { World } from '../types';
import { h, toast } from '../ui/dom';
import { syncScene } from './sceneSync';
import { flyToBox } from './camera';
import { costText } from '../logic/prod';
import {
  buttons, emptyDraft, estateAreaColors, estateNotes, estateOfDir, estateOfPath, newEstates, planRows, setRowNote, toggleRow,
  type Draft, type RowVerdict, type SplitList, type SplitPlan,
} from '../logic/split';

const POLL_MS = 2500;
export type SplitView = 'przed' | 'po';

export interface ListState { path: string; loading: boolean; list: SplitList | null; error: string | null }

export class SplitController {
  /** the plans of the estate whose card is open (one at a time) */
  private st: ListState | null = null;
  private stFor = '';
  private listTimer = 0;
  private listToken = 0;
  /** the plan view */
  areaId: string | null = null;
  path = '';
  plan: SplitPlan | null = null;
  loading = false;
  error: string | null = null;
  draft: Draft = emptyDraft();
  implement = false;
  view: SplitView = 'przed';
  /** the estate of the row under the pointer (or tapped) */
  hovered: string | null = null;
  busy: string | null = null;
  private afterWorld: World | null = null;
  private afterFor: string | null = null;
  private beforeWorld: World | null = null;
  private viewBusy = false;
  private timer = 0;
  private token = 0;

  constructor(private app: App) {
    app.nav.register('split', {
      bar: () => this.bar(),
      show: () => this.frame(),
      backLabel: 'Podział',
      exit: () => this.clear(),
    });
  }

  get available(): boolean { return !!this.app.source.splitList; }
  get open(): boolean { return this.app.nav.is('split'); }

  // -- the estate card ----------------------------------------------------------------------------------------------
  private listId(path: string): string { return `${this.app.key}|${path}`; }

  /** The plans of an estate; asked for the first time they start loading (the card is drawn again when they arrive). */
  of(path: string): ListState {
    if (this.stFor !== this.listId(path) || !this.st) {
      this.stFor = this.listId(path);
      this.st = { path, loading: true, list: null, error: null };
      void this.loadList(path);
    }
    return this.st;
  }

  /** Forget the lists (a new world, another project). */
  reset(): void { clearTimeout(this.listTimer); this.listToken++; this.st = null; this.stFor = ''; }

  private async loadList(path: string): Promise<void> {
    clearTimeout(this.listTimer);
    const mine = ++this.listToken, want = this.listId(path);
    let list: SplitList | null = null, error: string | null = null;
    try { list = await this.app.source.splitList!(this.app.key, path); } catch (e) { error = (e as Error).message; }
    if (mine !== this.listToken || this.stFor !== want) return;
    this.st = { path, loading: false, list, error: this.st?.error ?? error };
    if (list?.items.some((r) => !r.example && (r.state === 'queued' || r.state === 'running'))) this.listTimer = window.setTimeout(() => void this.loadList(path), POLL_MS);
    this.app.sync();
  }

  /** "Podziel osiedle": a plan there is opens; otherwise Friday is asked for one (after a confirmation of the cost). */
  async act(areaId: string, openId: string | null): Promise<void> {
    if (openId) { await this.openPlan(areaId, openId); return; }
    const a = this.app.idx?.area(areaId);
    if (!a || this.busy) return;
    const list = this.st?.list;
    const ok = await this.app.prod.ui.confirm({ title: 'Podziel osiedle', localReason: null, steps: [{ kind: 'assess-order', body: {}, title: `Plan podziału: ${a.path}`,
      effect: 'AI we Friday zaproponuje mniejsze osiedla, co gdzie przenieść i w jakiej kolejności. Niczego nie zmieni w kodzie.',
      cost: list?.avgUsd != null ? `Koszt modelu: średnio $${list.avgUsd.toFixed(2)} za ocenę.` : 'Ocena kosztuje: model czyta kod osiedla.', link: null }] });
    if (!ok) return;
    this.busy = 'start';
    this.app.sync();
    try {
      const id = await this.app.source.splitOrder!(this.app.key, { kind: 'package', path: a.path });
      void this.app.orders.load();
      if (this.st) this.st.error = null;
      this.busy = null;
      this.reset();
      await this.openPlan(areaId, id);
    } catch (e) {
      this.busy = null;
      if (this.st) this.st.error = (e as Error).message;
      toast((e as Error).message, 'error');
      this.app.sync();
    }
  }

  // -- the plan view ------------------------------------------------------------------------------------------------
  async openPlan(areaId: string, id: string): Promise<void> {
    const a = this.app.idx?.area(areaId);
    if (!a) return;
    const same = this.open && this.areaId === areaId;
    if (!same) this.app.nav.enter('split', areaId);
    else this.leaveAfter();
    this.areaId = areaId;
    this.path = a.path;
    this.app.sel = null;
    this.app.streetContext = null;
    this.hovered = null;
    this.error = null;
    await this.load(id, true);
  }

  /** "Pokaż na mapie" of the bar: the camera frames the estate being split (in "Po" its new sub-estates stand inside it). */
  private frame(): void {
    const w = this.app.world;
    const r = w?.areas.find((a) => a.path === this.path)?.rect;
    if (r) flyToBox(this.app, r.x, r.z, r.x + r.w, r.z + r.d, 24);
  }

  private async load(id: string, fresh: boolean): Promise<void> {
    clearTimeout(this.timer);
    const mine = ++this.token;
    if (fresh) { this.loading = true; this.app.sync(); }
    try {
      const p = await this.app.source.splitPlan!(this.app.key, id);
      if (mine !== this.token || !this.open) return;
      if (this.plan?.id !== p.id) { this.draft = emptyDraft(); this.implement = false; }
      this.plan = p;
      this.error = null;
      if (p.state === 'queued' || p.state === 'running') this.timer = window.setTimeout(() => void this.load(id, false), POLL_MS);
    } catch (e) {
      if (mine !== this.token) return;
      this.error = (e as Error).message;
    }
    this.loading = false;
    this.app.sync();
  }

  /** "Wersja 1 · 2 · 3": another version of the chain (the older ones are read-only). */
  version(id: string): void {
    if (this.plan?.id === id) return;
    this.leaveAfter();
    void this.load(id, true);
  }

  clear(): void {
    clearTimeout(this.timer);
    this.token++;
    this.leaveAfter();
    this.afterWorld = null;
    this.afterFor = null;
    this.areaId = null;
    this.plan = null;
    this.loading = false;
    this.error = null;
    this.draft = emptyDraft();
    this.hovered = null;
    this.busy = null;
  }

  close(): void { this.app.nav.close('split'); }

  // -- decisions ----------------------------------------------------------------------------------------------------
  decide(estate: string, v: RowVerdict): void { this.draft = toggleRow(this.draft, estate, v); this.app.sync(); }
  /** typing: no redraw (the field keeps the focus); the caller refreshes the buttons */
  note(estate: string | null, text: string): void {
    this.draft = estate === null ? { ...this.draft, note: text.slice(0, 2000) } : setRowNote(this.draft, estate, text);
  }
  get buttons() { return this.plan ? buttons(this.plan, this.draft, this.st?.list ?? null, !!this.busy) : null; }

  /** "Popraw propozycję": Friday makes a new version from the decisions and the note. */
  async revise(): Promise<void> {
    const p = this.plan, b = this.buttons;
    if (!p?.data || !b?.revise.enabled) return;
    this.busy = 'revise';
    this.app.sync();
    try {
      const notes = estateNotes(this.draft, p.data.estates);
      const id = await this.app.source.splitOrder!(this.app.key, { kind: 'package', path: p.path, revise: Number(p.id), note: this.draft.note.trim(), estateNotes: notes });
      void this.app.orders.load();
      this.busy = null;
      this.draft = emptyDraft();
      this.leaveAfter();
      this.reset();
      toast('Friday robi nową wersję planu.');
      await this.load(id, true);
    } catch (e) {
      this.busy = null;
      this.error = (e as Error).message;
      this.app.sync();
    }
  }

  /** "Zatwierdź plan": one issue per estate, in step order, after a confirmation listing them. */
  async approve(): Promise<void> {
    const p = this.plan, b = this.buttons;
    if (!p?.data || !b?.approve.enabled) return;
    const rows = planRows(p).filter((r) => b.options.includes(r.estate.id));
    const pkg = p.path.split('/').pop() ?? p.path;
    const list = rows.map((r, i) => `Refaktor ${pkg}: wydziel podpakiet ${r.estate.name} (krok ${i + 1} z ${rows.length})`);
    const ok = await this.app.prod.ui.confirm({ title: 'Zatwierdź plan', localReason: null, steps: [{ kind: 'assess-order', body: {}, title: `${rows.length} ${rows.length === 1 ? 'zgłoszenie' : rows.length < 5 ? 'zgłoszenia' : 'zgłoszeń'} po kolei`,
      effect: this.implement ? 'Friday założy te issue na GitHubie i od razu zleci implementację: każdy krok osobnym PR-em z recenzją, następny po scaleniu poprzedniego.'
        : 'Friday założy te issue na GitHubie, po kolei. Niczego nie zmieni w kodzie, dopóki nie zlecisz implementacji.',
      list, cost: this.implement ? costText(this.app.prod.status?.costs ?? {}, 'implement', 'implementację') ?? 'Implementacja kosztuje: model pisze kod (za każdy krok).' : 'Bez kosztu modelu.', link: null }] });
    if (!ok) return;
    this.busy = 'approve';
    this.app.sync();
    try {
      const r = await this.app.source.splitApprove!(this.app.key, p.id, { options: b.options, implement: this.implement, note: '' });
      toast(r.summary || 'Friday przyjął zlecenie.');
      void this.app.orders.load();
      this.busy = null;
      this.draft = emptyDraft();
      await this.load(p.id, false);
    } catch (e) {
      this.busy = null;
      this.error = (e as Error).message;
      this.app.sync();
    }
  }

  // -- the map ------------------------------------------------------------------------------------------------------
  /** A row under the pointer (or tapped): its buildings stay in colour, the rest steps back. Only the scene redraws. */
  hover(estate: string | null): void {
    if (this.hovered === estate) return;
    this.hovered = estate;
    syncScene(this.app);
    this.app.stage.wake();
    for (const tr of this.app.panel.el.querySelectorAll<HTMLElement>('tr[data-estate]')) tr.classList.toggle('hot', tr.dataset.estate === estate);
  }

  /** "Przed | Po": "Po" fetches the town after the plan once and swaps the scene, the camera stays. */
  async setView(v: SplitView): Promise<void> {
    const p = this.plan;
    if (!p || v === this.view || this.viewBusy) return;
    if (v === 'przed') { this.leaveAfter(); this.app.sync(); return; }
    if (!this.app.source.splitWorld) { toast('Ten serwer nie pokazuje miasta po podziale.', 'error'); return; }
    this.viewBusy = true;
    this.app.sync();
    try {
      if (!this.afterWorld || this.afterFor !== p.id) {
        const w = await this.app.source.splitWorld(this.app.key, p.id);
        if (this.plan?.id !== p.id || !this.open) return;
        this.afterWorld = w;
        this.afterFor = p.id;
      }
      this.beforeWorld = this.app.world;
      this.view = 'po';
      this.hovered = null;
      this.app.swapWorld(this.afterWorld);
      this.frame();
      const warn = this.afterWorld.project.warnings ?? [];
      if (warn.length) toast(warn.join(' '));
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      this.viewBusy = false;
      this.app.sync();
    }
  }
  get viewLoading(): boolean { return this.viewBusy; }

  /** Back to today's town (no sync: the caller redraws). */
  private leaveAfter(): void {
    if (this.view !== 'po') return;
    this.view = 'przed';
    const w = this.beforeWorld;
    this.beforeWorld = null;
    if (w) this.app.swapWorld(w, false);
  }

  /** What the scene paints: the proposed estates in their colours (Przed: where the files stand today; Po: the new
   *  estates), the rest of the estate in its own colours, the rest of the town dimmed. */
  scene(): { accent: Map<string, number>; focus: Set<string>; areaId: string | null; newAreas: World['areas']; areaColors: Map<string, number> } | null {
    const p = this.plan, w = this.app.world, idx = this.app.idx;
    if (!this.open || !p?.data || !w || !idx) return null;
    const rows = planRows(p), color = new Map(rows.map((r) => [r.estate.id, r.color]));
    const area = w.areas.find((a) => a.path === p.path) ?? null;
    const inArea = new Set(area ? idx.tree.buildingsIn(area.id) : []);
    const of = this.view === 'po' ? (path: string) => estateOfDir(p, path) : ((m) => (path: string) => m.get(path) ?? null)(estateOfPath(p, 'before'));
    const accent = new Map<string, number>(), focus = new Set<string>();
    for (const b of w.buildings) {
      if (!inArea.has(b.id)) continue;
      const e = of(b.path);
      if (this.hovered && e !== this.hovered) continue;
      focus.add(b.id);
      if (e && color.has(e)) accent.set(b.id, color.get(e)!);
    }
    const newAreas = this.view === 'po' ? newEstates(p, w.areas, this.hovered) : [];
    return { accent, focus, areaId: area?.id ?? null, newAreas, areaColors: estateAreaColors(p, newAreas, color) };
  }

  // -- the context bar ----------------------------------------------------------------------------------------------
  private bar() {
    const p = this.plan;
    const text = this.viewBusy ? 'Buduję widok po podziale…' : this.path || 'Wczytuję…';
    const canPo = !!p?.data && p.data.verdict === 'change' && p.data.moves.length > 0 && p.state === 'done';
    const sw = canPo ? h('div', { class: 'mode-switch cb-view', role: 'group', 'aria-label': 'Przed albo po podziale' },
      ...(['przed', 'po'] as const).map((v) => h('button', { class: 'seg-btn' + (this.view === v ? ' on' : ''), type: 'button', 'data-k': 'split-' + v,
        onclick: () => void this.setView(v), 'aria-pressed': String(this.view === v), disabled: this.viewBusy, 'aria-busy': String(this.viewBusy && v === 'po'),
        title: v === 'po' ? 'Miasto po podziale: nowe osiedla w ich kolorach' : 'Dzisiejsze osiedle: pliki w kolorach osiedli, do których trafią' }, v === 'po' ? 'Po' : 'Przed'))) : null;
    return { label: 'Podział osiedla', text, controls: [sw] };
  }
}
