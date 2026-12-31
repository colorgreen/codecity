// One way back from every view that takes over the map (logic/nav.ts has the rules; docs/contract.md, "Navigation: one
// way back"). A controller registers its view with a few hooks and calls `enter` when it starts showing it; the
// context bar, "← Mapa", Esc and the browser's Back all end here. The map as it was before the first view (selection,
// layers, lens, the map mode) is kept and comes back; the camera stays where the owner has it, entering and leaving.
//
// Reusable API, for a new view (say the estate split plan):
//   app.nav.register('split', { bar: () => ({ label: 'Podział osiedla', text: name, controls: [przedPo] }),
//                               exit: () => clearMyState(), backLabel: 'Podział' });
//   app.nav.enter('split', areaId);          // before the first sync that draws it (the history entry comes first)
//   app.nav.close('split');                  // its own close (a key, a button); "← Mapa" and Esc need nothing more
// Optional hooks: `suspend` / `resume` when another view opens over it and leaves again (only for the hosts in
// logic/nav.ts HOSTS). A list in the left column the view was picked from is `app.side` (ui/sideList.ts).
import type { App } from './app';
import type { Sel } from './state';
import type { Lens } from '../logic/lens';
import type { MapMode } from '../logic/mode';
import { backStep, mapSearch, NavStack, popAction, urlView, type ViewRef } from '../logic/nav';
import { writeLayers, type MapLayers } from '../logic/mapLayers';
import { browserStore } from '../camera/prefs';

/** What a view says in the context bar. */
export interface BarContent {
  /** the kind of thing shown, short: "Proces", "PR #987" */
  label: string;
  /** what exactly, in plain words: the process's name, the PR's title */
  text: string;
  /** at most a few controls of the view */
  controls?: (Node | null | false | undefined)[];
}

export interface ViewHooks {
  bar(): BarContent;
  /** the view leaves the map: clear its own state (no redraw: the caller does that) */
  exit(): void;
  /** another view opens over this one (hosts only) and later leaves again */
  suspend?(): void;
  resume?(): void;
  /** "Pokaż na mapie" of the bar: the camera to everything the view is about */
  show?(): void;
  /** the bar's back step to this view: "‹ Kronika" */
  backLabel: string;
}

/** The map as it was when the first view was entered. */
export interface MapSnapshot {
  sel: Sel | null; streetContext: Sel | null; flowStreets: string | null; boundaryFocus: string | null;
  layers: MapLayers & { flows: boolean }; lens: Lens; lensChosen: boolean; mode: MapMode;
}

/** How the history entry of a view is made: pushed now, a deep link (the plain map goes under it), or already there. */
export type EntryHistory = 'push' | 'deep' | 'have';

export class NavController {
  readonly stack = new NavStack<MapSnapshot>();
  private hooks = new Map<string, ViewHooks>();
  /** a history entry of ours is the current one */
  private pushed = false;
  /** the app stepped back over its own entry: the next popstate is that */
  private expectPop = false;

  constructor(private app: App) {
    window.addEventListener('popstate', () => this.onPop());
  }

  register(kind: string, hooks: ViewHooks): void { this.hooks.set(kind, hooks); }

  get canShow(): boolean { const t = this.stack.top; return !!t && !!this.hooks.get(t.kind)?.show; }
  showAll(): void { const t = this.stack.top; if (t) this.hooks.get(t.kind)?.show?.(); }

  get active(): boolean { return this.stack.active; }
  get top(): ViewRef | null { return this.stack.top; }
  is(kind: string): boolean { return this.stack.top?.kind === kind; }
  has(kind: string): boolean { return this.stack.has(kind); }
  /** The bar's content of the top view (null: no view, the bar is hidden). */
  bar(): BarContent | null { const t = this.stack.top; return t ? this.hooks.get(t.kind)?.bar() ?? null : null; }
  /** The bar's back step, when there is one: the waiting view, or the list the view was picked from. */
  backStep(): { label: string; run: () => void } | null {
    const st = backStep(this.stack.views, this.app.side.current?.id ?? null);
    if (!st) return null;
    if (st.to === 'view') return { label: this.hooks.get(st.kind)?.backLabel ?? st.kind, run: () => this.back() };
    return { label: this.app.side.current?.title ?? '', run: () => this.back() };
  }

  /** A view starts showing. Call it before the sync that draws the view (the history entry must come first). */
  enter(kind: string, id: string | null, how: EntryHistory = 'push'): void {
    const r = this.stack.enter({ kind, id }, () => this.capture());
    for (const v of r.exited) this.hooks.get(v.kind)?.exit();
    if (r.suspended) this.hooks.get(r.suspended.kind)?.suspend?.();
    if (r.resumed) this.hooks.get(r.resumed.kind)?.resume?.();
    if (r.plan === 'first') this.pushEntry(how);
  }

  /** The bar's back step: the top view leaves; the view under it comes back, or the map (a list it came from stays). */
  back(): void {
    const r = this.stack.back();
    if (!r.exited) return;
    this.hooks.get(r.exited.kind)?.exit();
    if (r.resumed) { this.hooks.get(r.resumed.kind)?.resume?.(); this.app.sync(); return; }
    this.toMap(r.restore, false);
    // phones: the list the view was picked from comes back as its sheet
    this.app.side.reveal();
  }

  /** "← Mapa", one Esc, the browser's Back: every view leaves, the lists close, the map comes back as it was. */
  home(fromPop = false): void {
    const r = this.stack.home();
    for (const v of r.exited) this.hooks.get(v.kind)?.exit();
    this.app.side.close(false);
    if (!r.exited.length) { this.app.sync(); return; }
    this.toMap(r.restore, fromPop);
  }

  /** A view's own close (its key, its "Wróć do mapy"): it and anything over it leave. */
  close(kind: string): void {
    const r = this.stack.close(kind);
    if (!r.exited.length) return;
    for (const v of r.exited) this.hooks.get(v.kind)?.exit();
    if (r.resumed) { this.hooks.get(r.resumed.kind)?.resume?.(); this.app.sync(); return; }
    this.toMap(r.restore, false);
  }

  /** The subject of the top view changed in place (another PR from the list): nothing else moves. */
  retarget(id: string | null): void { const t = this.stack.top; if (t) this.stack.enter({ kind: t.kind, id }, () => this.capture()); }

  /** A new project: every view is dropped without bringing the old map back. */
  reset(): void {
    for (const v of this.stack.reset()) this.hooks.get(v.kind)?.exit();
    this.pushed = false;
  }

  private capture(): MapSnapshot {
    const a = this.app;
    return { sel: a.sel, streetContext: a.streetContext, flowStreets: a.flowStreets, boundaryFocus: a.boundaryFocus,
      layers: { ...a.layers }, lens: a.lens, lensChosen: a.lensChosen, mode: a.mode };
  }

  /** Bring the map back as it was and step back over the view's history entry. */
  private toMap(s: MapSnapshot | null, fromPop: boolean): void {
    const a = this.app;
    if (s) {
      a.sel = s.sel && a.idx && a.exists(s.sel) ? s.sel : null;
      a.streetContext = a.sel ? s.streetContext : null;
      a.flowStreets = s.flowStreets;
      a.boundaryFocus = s.boundaryFocus;
      a.follow = null;
      a.layers = { ...s.layers };
      writeLayers(browserStore(), { quality: s.layers.quality, deps: s.layers.deps, agents: s.layers.agents, foreign: s.layers.foreign });
      a.lens = s.lens;
      a.lensChosen = s.lensChosen;
      a.mode = s.mode;
      a.panel.startMin = false;
    }
    if (this.pushed && !fromPop) { this.expectPop = true; history.back(); }
    this.pushed = false;
    a.sync();
    if (s && a.sel?.t === 'b') void a.loadDetail(a.sel.id);
  }

  private pushEntry(how: EntryHistory): void {
    if (how === 'have') { this.pushed = true; return; }
    const here = location.pathname + location.search + location.hash;
    // a deep link: the plain map goes under the view, so Back leads to the map and not out of the app
    if (how === 'deep') history.replaceState(null, '', location.pathname + mapSearch(location.search) + location.hash);
    history.pushState({ codecityView: true }, '', here);
    this.pushed = true;
  }

  private onPop(): void {
    const act = popAction(this.stack.active, this.expectPop, urlView(location.search));
    this.expectPop = false;
    if (act === 'leave') { this.home(true); return; }
    if (act === 'open') { this.pushed = true; void this.app.openFromUrl(); return; }
    // our own step back: the entry under the view holds the URL of the map at that time; write today's
    this.app.writeUrlNow();
  }
}
