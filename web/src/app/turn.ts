// A pull request's review (docs/contract.md, "Pull requests: the review"): one plain page. Opening a PR shows every
// change at once in the four change colours; the card lists the findings with a decision per row and one primary
// button. Underneath, the server's turn API (phases build → inspect → result → accepted) is driven by the client
// (logic/review.ts): the owner never steps through phases. The construction replay stays as an optional control.
import type { Action, Turn, World } from '../types';
import type { TurnView } from '../logic/after';
import type { App } from './app';
import type { EntryHistory } from './nav';
import { toast } from '../ui/dom';
import { needsDecision } from '../logic/turnRules';
import { reviewEvents } from '../logic/mapLayers';
import { fixLimitReached, fixLimitText, reopenDecisions, saveDecisions, type ReviewApi, type SentTo } from '../logic/review';
import { ApiError } from '../data/source';
import { flyToBox, flyToSel } from './camera';
import { changeBox } from '../logic/changes';
import { mapPlan, planBox, planLines, unionBox, withRules } from '../logic/planChanges';
import { prBar } from '../ui/cards/prCard';

const AUTO_MS = 2600;

/** Polish messages for the server's turn errors (the server's own text is the fallback). */
export function friendlyError(e: unknown, turn: Turn | null): string {
  if (e instanceof ApiError) {
    switch (e.code) {
      case 'crew_limit': return fixLimitText(turn?.budget.crews ?? 3) + ' Odłóż albo przyjmij którąś z nich.';
      case 'undecided': return 'Najpierw zdecyduj o każdej uwadze (poza obalonymi).';
      case 'phase_locked': return 'Decyzje są już zapisane. Kliknij „Zmień decyzje”, żeby je poprawić.';
      case 'phase_order': return 'Stan przeglądu zmienił się w innym oknie. Odśwież stronę.';
      case 'unknown_event': return 'Tej uwagi nie ma już w tym PR-ze. Odśwież stronę.';
      case 'network': return e.message;
    }
  }
  return (e as Error).message;
}

export class TurnController {
  turn: Turn | null = null;
  step = 0;
  /** every change of the PR at once (the default); false while the replay stands at one step */
  whole = true;
  busy = false;
  panelDismissed = false;
  /** where the decisions went in this session (the outcome line), and the code map's approval */
  sentTo: SentTo = null;
  approvedTo: SentTo = null;
  /** the line of the plan picked from the card or a sign (it stays bright, the others step back) */
  planFocus: string | null = null;
  /** the plan changes as the server sent them (before the owner's rules are applied) */
  private rawPlan: Turn['plan'] = null;
  private auto: number | null = null;
  /** a refactor proposal: "Przed" (today's town with the changes) or "Po" (the town after the PR, `GET .../world`) */
  view: TurnView = 'przed';
  /** the town after the PR, fetched once per PR */
  afterWorld: World | null = null;
  private afterFor: string | null = null;
  /** today's town while "Po" is shown (the scene shows the after-world) */
  beforeWorld: World | null = null;
  private viewBusy = false;

  constructor(private app: App) {
    app.nav.register('pr', {
      bar: () => prBar(app),
      backLabel: 'PR',
      // the review leaves the map: its state goes, the map comes back from the navigation's snapshot
      exit: () => { this.clear(); app.changeCtl.clear(); this.panelDismissed = false; app.flowStreets = null; },
    });
  }

  get autoPlaying(): boolean { return this.auto !== null; }
  /** the replay stands at a step or plays */
  get replaying(): boolean { return !!this.turn && (!this.whole || this.auto !== null); }

  clear(): void {
    this.stopAuto();
    this.leaveAfter();
    this.afterWorld = null;
    this.afterFor = null;
    this.turn = null;
    this.step = 0;
    this.whole = true;
    this.planFocus = null;
    this.sentTo = null;
    this.approvedTo = null;
  }

  /** Take a turn from the server: its plan changes are read under the owner's current rules (see `withRules`). */
  private take(t: Turn): Turn {
    this.rawPlan = t.plan;
    t.plan = withRules(t.plan, this.app.plan.data?.rules);
    this.turn = t;
    return t;
  }

  /**
   * The owner's rules changed (a decision on a dependency, or the plan was loaded): the open turn's flags follow at
   * once, and with `refetch` the turn is read again so the server's own flags (and the agent's observations) agree.
   */
  async rulesChanged(refetch: boolean): Promise<void> {
    const t = this.turn;
    if (!t) return;
    t.plan = withRules(this.rawPlan, this.app.plan.data?.rules);
    if (!refetch) return;
    try {
      const fresh = await this.app.source.turn(this.app.key, t.pr.id);
      if (this.turn?.pr.id !== t.pr.id) return;
      this.take(fresh);
    } catch { /* the local flags already show the decision */ }
    this.app.sync();
  }

  /** Open a dependency of the plan (a warning in the card or on the map): its card with the owner's decision, the line bright on the map. */
  openDependency(i: number): void {
    const d = this.turn?.plan?.dependencies[i];
    if (!d) return;
    this.planFocus = 'd' + i;
    this.app.select({ t: 'pd', id: String(i) }, false);
    const line = planLines(this.mapPlan).find((l) => l.key === 'd' + i);
    const box = line ? planBox([line], false) : null;
    if (box) flyToBox(this.app, box[0], box[1], box[2], box[3], 40);
  }

  /** All the plan's warnings (the "+N ostrzeżeń" sign of the map): the PR card, its "Więcej" open at the plan changes. */
  showWarnings(): void {
    this.planFocus = null;
    this.panelDismissed = false;
    this.app.deselect();
    requestAnimationFrame(() => {
      const el = this.app.panel.el;
      el.classList.remove('min');
      const d = el.querySelector<HTMLDetailsElement>('details.more');
      if (d) d.open = true;
      el.querySelector('.plan-more')?.scrollIntoView({ block: 'start' });
    });
  }

  /** Whether the map shows the turn's plan: always, except a refactor's (told in terms of the town after) outside "Po". */
  get planOnMap(): boolean { return !!this.turn && (!this.turn.after || this.view === 'po'); }
  /** The plan as the map draws it (see `mapPlan`). */
  get mapPlan() { return mapPlan(this.turn?.plan ?? null, this.planOnMap, (id) => !!this.app.idx?.area(id)); }

  /** The other world the turn compares with: in "Po" today's town, in "Przed" the town after the PR (when fetched). */
  get otherWorld(): World | null { return this.view === 'po' ? this.beforeWorld : this.afterWorld; }

  /** "Przed | Po" of a refactor proposal. "Po" fetches the town after the PR once and swaps the scene, the camera stays. */
  async setView(v: TurnView): Promise<void> {
    const t = this.turn;
    if (!t?.after || v === this.view || this.viewBusy) return;
    if (v === 'przed') { this.leaveAfter(); this.app.sync(); return; }
    if (!this.app.source.afterWorld) { toast('Ten serwer nie pokazuje miasta po zmianie.', 'error'); return; }
    this.viewBusy = true;
    this.app.bar.render();
    try {
      if (!this.afterWorld || this.afterFor !== t.pr.id) {
        const w = await this.app.source.afterWorld(this.app.key, t.pr.id);
        if (this.turn?.pr.id !== t.pr.id) return;
        this.afterWorld = w;
        this.afterFor = t.pr.id;
      }
      this.stopAuto();
      this.whole = true;
      this.planFocus = null;
      this.beforeWorld = this.app.world;
      this.view = 'po';
      this.app.swapWorld(this.afterWorld);
    } catch (e) {
      toast('Nie udało się wczytać miasta po zmianie: ' + friendlyError(e, t), 'error');
    } finally {
      this.viewBusy = false;
      this.app.bar.render();
    }
  }
  toggleView(): Promise<void> { return this.setView(this.view === 'po' ? 'przed' : 'po'); }
  get viewLoading(): boolean { return this.viewBusy; }

  /** Back to today's town (no sync: the caller redraws). */
  private leaveAfter(): void {
    if (this.view !== 'po') return;
    this.view = 'przed';
    const w = this.beforeWorld;
    this.beforeWorld = null;
    if (w) this.app.swapWorld(w, false);
  }

  /** Open a PR's review: every change at once, the camera framing all of them. `how`: see app/nav.ts. */
  async open(prId: string, view: TurnView = 'przed', how: EntryHistory = 'push'): Promise<void> {
    const t = await this.app.source.turn(this.app.key, prId);
    const same = this.turn?.pr.id === prId;
    // the view comes first: the map as it is now is kept and the history entry is made before anything is drawn
    this.app.nav.enter('pr', prId, how);
    this.stopAuto();
    if (!same) { this.leaveAfter(); this.afterWorld = null; this.afterFor = null; this.sentTo = null; this.approvedTo = null; }
    this.take(t);
    this.step = 0;
    this.whole = true;
    this.panelDismissed = false;
    this.app.sel = null;
    this.app.streetContext = null;
    this.app.sync();
    this.flyToSite();
    if (view === 'po' && t.after) await this.setView('po');
  }

  /** The review's own close (its keys): the same as "← Mapa" when nothing waits under it. */
  leave(): void { if (this.turn) this.app.nav.close('pr'); }

  // -- the optional construction replay ------------------------------------------------------------------------------

  setStep(i: number): void {
    if (!this.turn || this.view === 'po') return;
    this.step = Math.max(0, Math.min(this.turn.steps.length - 1, i));
    this.whole = false;
    this.planFocus = null;
    this.panelDismissed = false;
    this.app.sel = null;
    this.app.sync();
    this.flyToStep();
  }
  /** Back to every change of the PR at once (the default view of a review). */
  showWhole(): void {
    if (!this.turn) return;
    this.stopAuto();
    this.whole = true;
    this.app.sync();
    this.flyToSite();
  }

  /** "Odtwórz budowę": the changes step by step, foundations first; at the end every change stands again. */
  toggleAuto(): void {
    if (this.auto !== null) { this.stopAuto(); this.app.sync(); return; }
    if (!this.turn || this.view === 'po' || !this.turn.steps.length) return;
    if (this.whole || this.step >= this.turn.steps.length - 1) this.setStep(0);
    this.auto = window.setInterval(() => {
      if (!this.turn) { this.stopAuto(); return; }
      if (this.step >= this.turn.steps.length - 1) { this.showWhole(); return; }
      this.setStep(this.step + 1);
    }, AUTO_MS);
    this.app.sync();
  }
  stopAuto(): void { if (this.auto !== null) { clearInterval(this.auto); this.auto = null; } }

  // -- findings and decisions ------------------------------------------------------------------------------------------

  /** Ordered findings for keyboard navigation: those needing a decision first, then the rest (smells with "Jakość kodu"). */
  ordered(): string[] {
    if (!this.turn) return [];
    const need = new Set(needsDecision(this.turn));
    return [...reviewEvents(this.turn.events, this.app.layers)].sort((a, b) => Number(need.has(b.id)) - Number(need.has(a.id))).map((e) => e.id);
  }

  cycleEvent(dir: number): void {
    const list = this.ordered();
    if (!list.length) return;
    const cur = this.app.sel?.t === 'ev' ? list.indexOf(this.app.sel.id) : -1;
    const nextIdx = cur < 0 ? (dir > 0 ? 0 : list.length - 1) : (cur + dir + list.length) % list.length;
    this.app.select({ t: 'ev', id: list[nextIdx] });
  }
  next(): void { this.cycleEvent(1); }
  prev(): void { this.cycleEvent(-1); }

  private api(prId: string): ReviewApi {
    const s = this.app.source, key = this.app.key;
    return { decide: (id, a) => s.decide(key, prId, id, a), phase: (p) => s.phase(key, prId, p), reset: () => s.reset(key, prId) };
  }

  private async call(fn: () => Promise<Turn>): Promise<boolean> {
    if (this.busy) return false;
    this.busy = true;
    this.app.sync();
    try {
      this.take(await fn());
      return true;
    } catch (e) {
      toast(friendlyError(e, this.turn), 'error');
      return false;
    } finally {
      this.busy = false;
      this.app.sync();
    }
  }

  async decide(eventId: string, action: Action | null): Promise<void> {
    const t = this.turn;
    if (!t) return;
    if (action === 'fix' && fixLimitReached(t, eventId)) { toast(fixLimitText(t.budget.crews) + ' Odłóż albo przyjmij którąś z nich.', 'error'); return; }
    await this.call(() => this.app.source.decide(this.app.key, t.pr.id, eventId, action));
  }

  /**
   * The primary button: "Zapisz decyzje", or in prod mode "Wyślij decyzje do Friday" (the confirmation lists what Friday
   * will do; a cancel or a failure keeps the decisions open). Then the server's phases move on to `result`.
   */
  async save(): Promise<void> {
    const t = this.turn;
    if (!t || this.busy) return;
    this.stopAuto();
    const went = await this.app.prod.beforePhase('result');
    if (!went) return;
    const ok = await this.call(() => saveDecisions(this.api(t.pr.id), this.turn ?? t));
    if (ok) { this.sentTo = went; this.app.sync(); }
  }

  /** Prod mode after saving: the code map's approval (or its review with the reactions) in Friday. */
  async approve(): Promise<void> {
    const t = this.turn;
    if (!t || this.busy || t.phase !== 'result') return;
    const went = await this.app.prod.beforePhase('accepted');
    if (!went) return;
    const ok = await this.call(() => this.app.source.phase(this.app.key, t.pr.id, 'accepted'));
    if (ok) { this.approvedTo = went; this.app.sync(); }
  }

  /** "Zmień decyzje": the decisions are open again, as they were. */
  async reopen(): Promise<void> {
    const t = this.turn;
    if (!t) return;
    const ok = await this.call(() => reopenDecisions(this.api(t.pr.id), t));
    if (ok) { this.sentTo = null; this.approvedTo = null; this.app.sync(); }
  }

  // -- the camera ------------------------------------------------------------------------------------------------------

  flyToStep(): void {
    const st = this.turn?.steps[this.step];
    if (!st) return;
    // the step's buildings and provisional sites (added files, the other end of a rename)
    const box = changeBox(this.turn!, (id) => this.app.idx?.building(id), this.step);
    if (!box) {
      // a step that only changes data shapes: show the buildings using them (the roads carrying them are highlighted)
      const users = [...new Set(st.changes.flatMap((c) => c.shapeIds ?? []).flatMap((id) => this.app.idx?.shapes.get(id)?.users ?? []))];
      if (users.length) this.flyToIds(users);
      return;
    }
    const ids = st.changes.map((c) => c.buildingId).filter((x): x is string => !!x && !!this.app.idx?.building(x));
    if (ids.length === 1 && !st.changes.some((c) => c.site)) { flyToSel(this.app, { t: 'b', id: ids[0] }); return; }
    flyToBox(this.app, box[0], box[1], box[2], box[3], 75);
  }

  /** Frame every change of the PR: changed buildings, provisional sites and the old ends of renames. */
  flyToSite(): void {
    if (!this.turn) return;
    // flagged new dependencies are framed too: they must not fall off the screen
    const box = unionBox(changeBox(this.turn, (id) => this.app.idx?.building(id)), planBox(planLines(this.mapPlan)));
    if (box) flyToBox(this.app, box[0], box[1], box[2], box[3], 75);
  }

  /** Fly to one line of the plan (a dependency or resource use picked from the card or a sign) and keep it bright. */
  focusPlan(key: string | null): void {
    this.planFocus = key;
    this.app.sel = null;
    this.app.sync();
    const line = key ? planLines(this.mapPlan).find((l) => l.key === key) : undefined;
    const box = line ? planBox([line], false) : null;
    if (box) flyToBox(this.app, box[0], box[1], box[2], box[3], 40);
  }

  private flyToIds(ids: string[]): void {
    const bs = ids.map((id) => this.app.idx!.building(id)).filter((b) => !!b);
    if (!bs.length) return;
    flyToBox(this.app, Math.min(...bs.map((b) => b!.x)), Math.min(...bs.map((b) => b!.z)),
      Math.max(...bs.map((b) => b!.x + b!.w)), Math.max(...bs.map((b) => b!.z + b!.d)), 75);
  }
}
