// The game: one pull request is one turn (build, inspect, result, accepted).
import type { Action, Phase, Turn, World } from '../types';
import type { TurnView } from '../logic/after';
import type { App } from './app';
import { selAfterTurn } from './state';
import { toast } from '../ui/dom';
import { canFinish, crewsLeft, needsDecision } from '../logic/turnRules';
import { ApiError } from '../data/source';
import { flyToBox, flyToSel } from './camera';
import { changeBox } from '../logic/changes';
import { mapPlan, planBox, planLines, unionBox, withRules } from '../logic/planChanges';

const AUTO_MS = 2600;

/** Polish messages for the server's turn errors (the server's own text is the fallback). */
export function friendlyError(e: unknown, turn: Turn | null): string {
  if (e instanceof ApiError) {
    switch (e.code) {
      case 'crew_limit': return `Wszystkie ekipy${turn ? ` (${turn.budget.crews})` : ''} są już w pracy. Odłóż albo przyjmij to zgłoszenie, albo cofnij inną decyzję.`;
      case 'undecided': return 'Najpierw zdecyduj o każdym zgłoszeniu (poza obalonymi), potem zakończ turę.';
      case 'phase_locked': return 'Tura jest już po inspekcji: decyzji nie można zmienić. Zagraj jeszcze raz, żeby zacząć od nowa.';
      case 'phase_order': return 'Etapy idą po kolei: budowa, inspekcja, po rundzie, odebrane. Cofnąć się można tylko przez „Zagraj jeszcze raz”.';
      case 'unknown_event': return 'Tego zgłoszenia nie ma już w tej turze. Odśwież stronę.';
      case 'network': return e.message;
    }
  }
  return (e as Error).message;
}

export class TurnController {
  turn: Turn | null = null;
  step = 0;
  /** the whole-PR view of the build phase: every change coloured, the camera framing all of them */
  whole = false;
  busy = false;
  panelDismissed = false;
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

  constructor(private app: App) {}

  get autoPlaying(): boolean { return this.auto !== null; }

  clear(): void {
    this.stopAuto();
    this.leaveAfter();
    this.afterWorld = null;
    this.afterFor = null;
    this.turn = null;
    this.step = 0;
    this.whole = false;
    this.planFocus = null;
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
      // keep the place in the replay: only the data is new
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
    this.app.turnbar.render();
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
      this.app.turnbar.render();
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

  async open(prId: string, quiet = false, view: TurnView = 'przed'): Promise<void> {
    const t = await this.app.source.turn(this.app.key, prId);
    this.stopAuto();
    if (this.turn?.pr.id !== prId) { this.leaveAfter(); this.afterWorld = null; this.afterFor = null; }
    this.take(t);
    this.step = 0;
    // a turn opens on the footprint of the whole PR; the steps then focus one by one
    this.whole = true;
    this.panelDismissed = false;
    this.app.sel = null;
    this.app.sync();
    this.flyToSite();
    if (!quiet) toast(`${t.after ? 'Propozycja' : 'Tura'}: ${t.pr.number ? '#' + t.pr.number + ' ' : ''}${t.pr.title}`);
    if (view === 'po' && t.after) await this.setView('po');
  }

  close(): void { this.leave(); }

  /**
   * "Zakończ przegląd" (the turn bar's button, Esc twice, the PR picker): back to the town without a turn. The camera
   * stays where it is; a plain place of the map stays selected, the turn's own selections go (see `selAfterTurn`).
   */
  leave(): void {
    if (!this.turn) return;
    const app = this.app;
    const keep = selAfterTurn(app.sel, this.view === 'po');
    this.clear();
    app.changeCtl.clear();
    app.sel = keep && app.idx && (keep.t !== 'b' || app.idx.building(keep.id)) ? keep : null;
    app.streetContext = app.sel && (app.sel.t === 'b' || app.sel.t === 'a' || app.sel.t === 'sh') ? app.sel : null;
    app.flowStreets = null;
    this.panelDismissed = false;
    app.sync();
    app.tour.onTurnClosed();
  }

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
  /** Back to the footprint of the whole PR (all changes coloured and framed). */
  showWhole(): void {
    if (!this.turn) return;
    this.stopAuto();
    this.whole = true;
    this.panelDismissed = false;
    this.app.sel = null;
    this.app.sync();
    this.flyToSite();
  }

  next(): void {
    if (!this.turn) return;
    if (this.turn.phase === 'build') {
      if (this.whole) this.setStep(0);
      else if (this.step < this.turn.steps.length - 1) this.setStep(this.step + 1);
      else this.stopAuto();
    } else this.cycleEvent(1);
  }
  prev(): void {
    if (!this.turn) return;
    if (this.turn.phase === 'build') { if (this.step > 0) this.setStep(this.step - 1); else if (!this.whole) this.showWhole(); }
    else this.cycleEvent(-1);
  }

  toggleAuto(): void {
    if (this.auto !== null) { this.stopAuto(); this.app.turnbar.render(); return; }
    if (!this.turn || this.view === 'po') return;
    if (this.whole || this.step >= this.turn.steps.length - 1) this.setStep(0);
    this.auto = window.setInterval(() => {
      if (!this.turn || this.turn.phase !== 'build' || this.step >= this.turn.steps.length - 1) { this.stopAuto(); this.app.turnbar.render(); return; }
      this.setStep(this.step + 1);
    }, AUTO_MS);
    this.app.turnbar.render();
  }
  stopAuto(): void { if (this.auto !== null) { clearInterval(this.auto); this.auto = null; } }

  /** Ordered events for keyboard navigation: those needing a decision first, then the rest. */
  ordered(): string[] {
    if (!this.turn) return [];
    const need = new Set(needsDecision(this.turn));
    return [...this.turn.events].sort((a, b) => Number(need.has(b.id)) - Number(need.has(a.id))).map((e) => e.id);
  }

  cycleEvent(dir: number): void {
    const list = this.ordered();
    if (!list.length) return;
    const cur = this.app.sel?.t === 'ev' ? list.indexOf(this.app.sel.id) : -1;
    const nextIdx = cur < 0 ? (dir > 0 ? 0 : list.length - 1) : (cur + dir + list.length) % list.length;
    this.app.select({ t: 'ev', id: list[nextIdx] });
  }

  private async call(fn: () => Promise<Turn>): Promise<boolean> {
    if (this.busy) return false;
    this.busy = true;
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
    if (action === 'fix' && t.decisions[eventId] !== 'fix' && crewsLeft(t) <= 0) {
      toast(`Wszystkie ekipy (${t.budget.crews}) są już w pracy. Odłóż albo przyjmij to zgłoszenie, albo cofnij inną decyzję.`, 'error');
      return;
    }
    const ok = await this.call(() => this.app.source.decide(this.app.key, t.pr.id, eventId, action));
    if (ok && action && this.turn && this.turn.summary.open === 0 && canFinish(this.turn)) toast('Wszystkie zgłoszenia mają decyzję. Możesz zakończyć turę.');
  }

  async toPhase(phase: Phase): Promise<void> {
    const t = this.turn;
    if (!t) return;
    this.stopAuto();
    // prod mode: what Friday should do is confirmed and sent first; a cancel or a failure keeps the phase
    if (this.busy || !(await this.app.prod.beforePhase(phase))) return;
    const ok = await this.call(() => this.app.source.phase(this.app.key, t.pr.id, phase));
    if (!ok) return;
    this.app.sel = null;
    this.panelDismissed = false;
    this.app.sync();
    this.flyToSite();
  }

  async reset(): Promise<void> {
    const t = this.turn;
    if (!t) return;
    const ok = await this.call(() => this.app.source.reset(this.app.key, t.pr.id));
    if (!ok) return;
    this.step = 0;
    this.whole = true;
    this.app.sel = null;
    this.panelDismissed = false;
    this.app.sync();
    this.flyToSite();
  }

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

