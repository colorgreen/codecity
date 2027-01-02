// "Zaproponuj rozbudowę" (docs/contract.md, "Expanding an estate"): the server lays out on a copy how an estate would
// take its annexes in; the view shows the town before and after ("Przed | Po", the camera stays), the card says what
// moves, and only "Przyjmij rozbudowę" changes the map. Nothing is asked of Friday or a model.
import type { App } from './app';
import type { World } from '../types';
import { h, toast } from '../ui/dom';
import { ApiError } from '../data/source';
import { flyToBox } from './camera';
import { expandMarks, EXPAND_COLORS, type ExpandMarks, type ExpansionProposal, type ExpandView } from '../logic/expand';

export class ExpandController {
  areaId: string | null = null;
  name = '';
  proposal: ExpansionProposal | null = null;
  error: string | null = null;
  view: ExpandView = 'przed';
  applying = false;
  private before: World | null = null;
  private token = 0;

  constructor(private app: App) {
    app.nav.register('expand', { bar: () => this.bar(), show: () => this.frame(), backLabel: 'Rozbudowa', exit: () => this.clear() });
  }

  get available(): boolean { return !!this.app.source.expansion && !this.app.hypothetical; }
  get open(): boolean { return this.app.nav.is('expand'); }

  /** Ask for the proposal and show the town after it. */
  async start(areaId: string): Promise<void> {
    const a = this.app.idx?.area(areaId);
    if (!a || !this.available) return;
    this.app.nav.enter('expand', areaId);
    this.areaId = areaId;
    this.name = a.name;
    this.app.sel = null;
    this.app.streetContext = null;
    await this.load();
  }

  private async load(): Promise<void> {
    const mine = ++this.token;
    this.leaveAfter();
    this.proposal = null;
    this.error = null;
    this.app.sync();
    try {
      const p = await this.app.source.expansion!(this.app.key, this.areaId!);
      if (mine !== this.token || !this.open) return;
      this.proposal = p;
      this.name = p.expansion.name;
      this.setView('po');
      this.frame();
    } catch (e) {
      if (mine !== this.token) return;
      this.error = (e as Error).message;
      this.app.sync();
    }
  }

  setView(v: ExpandView): void {
    if (!this.proposal || v === this.view || this.applying) return;
    if (v === 'przed') this.leaveAfter();
    else {
      this.before = this.app.world;
      this.view = 'po';
      this.app.swapWorld(this.proposal.world);
    }
    this.app.sync();
  }

  /** Back to today's town (no sync: the caller redraws). */
  private leaveAfter(): void {
    if (this.view !== 'po') return;
    this.view = 'przed';
    const w = this.before;
    this.before = null;
    if (w) this.app.swapWorld(w, false);
  }

  /** "Przyjmij rozbudowę": the same step on the real map. A map that changed meanwhile gets a new proposal. */
  async accept(): Promise<void> {
    const app = this.app, p = this.proposal;
    if (!p || this.applying || !app.source.expandArea) return;
    this.applying = true;
    app.sync();
    const key = app.key, mine = this.token;
    try {
      await app.source.expandArea(key, p.expansion.areaId, p.expansion.stamp);
    } catch (e) {
      this.applying = false;
      if (mine !== this.token) { toast((e as Error).message, 'error'); return; }
      if (e instanceof ApiError && e.code === 'stale') {
        toast('Mapa zmieniła się w międzyczasie: pokazuję nową propozycję.');
        this.leaveAfter();
        await app.move.reload();
        await this.load();
        return;
      }
      toast((e as Error).message, 'error');
      app.sync();
      return;
    }
    this.applying = false;
    if (app.key !== key) return;
    // the new map first, then the view leaves: the selection it brings back is checked against the new map
    if (mine === this.token) { this.view = 'przed'; this.before = null; }
    await app.move.reload();
    if (mine === this.token) app.nav.close('expand');
    toast(`Osiedle ${p.expansion.name} jest rozbudowane.`);
    if (!app.nav.active && app.idx?.area(p.expansion.areaId)) app.select({ t: 'a', id: p.expansion.areaId });
  }

  close(): void { this.app.nav.close('expand'); }

  private clear(): void {
    this.token++;
    this.leaveAfter();
    this.areaId = null;
    this.proposal = null;
    this.error = null;
    this.applying = false;
  }

  /** The camera on the estate, its annexes and everything that makes room. */
  private frame(): void {
    const s = this.marks();
    const rs = [...(s?.areas.map((a) => a.rect) ?? []), ...(s?.empty.map((x) => x.rect) ?? [])];
    const own = this.app.idx?.area(this.areaId)?.rect;
    if (!rs.length && own) rs.push(own);
    if (rs.length) flyToBox(this.app, Math.min(...rs.map((r) => r.x)), Math.min(...rs.map((r) => r.z)), Math.max(...rs.map((r) => r.x + r.w)), Math.max(...rs.map((r) => r.z + r.d)), 24);
  }

  private marks(): ExpandMarks | null {
    const p = this.proposal, w = this.app.world;
    return this.open && p && w ? expandMarks(p.expansion, this.view, this.before ?? w, p.world) : null;
  }

  /** What the scene paints: the outlined estates stay in colour, the files of the annexes stand out, the rest steps back. */
  scene(): { accent: Map<string, number>; focus: Set<string>; areaId: string | null; newAreas: World['areas']; areaColors: Map<string, number>; empty: ExpandMarks['empty'] } | null {
    const m = this.marks(), idx = this.app.idx, p = this.proposal;
    if (!m || !idx || !p) return null;
    const focus = new Set(m.areas.flatMap((a) => idx.tree.buildingsIn(a.id)));
    const today = this.before ?? this.app.world!;
    const gone = new Set(p.expansion.annexes.map((a) => a.id));
    // the annexes' own buildings; an annex of a new subdirectory has estates of its own inside
    for (let grew = true; grew;) { grew = false; for (const a of today.areas) if (a.parentId && gone.has(a.parentId) && !gone.has(a.id)) { gone.add(a.id); grew = true; } }
    const accent = new Map(today.buildings.filter((b) => gone.has(b.areaId)).map((b) => [b.id, this.view === 'po' ? EXPAND_COLORS.estate : EXPAND_COLORS.annex] as [string, number]));
    return { accent, focus, areaId: null, newAreas: m.areas, areaColors: m.colors, empty: m.empty };
  }

  private bar() {
    const text = this.proposal || this.error ? this.name : 'Układam propozycję…';
    const sw = this.proposal ? h('div', { class: 'mode-switch cb-view', role: 'group', 'aria-label': 'Przed albo po rozbudowie' },
      ...(['przed', 'po'] as const).map((v) => h('button', { class: 'seg-btn' + (this.view === v ? ' on' : ''), type: 'button', 'data-k': 'expand-' + v,
        onclick: () => this.setView(v), 'aria-pressed': String(this.view === v), disabled: this.applying,
        title: v === 'po' ? 'Miasto po rozbudowie' : 'Dzisiejsze miasto' }, v === 'po' ? 'Po' : 'Przed'))) : null;
    return { label: 'Rozbudowa osiedla', text, controls: [sw] };
  }
}
