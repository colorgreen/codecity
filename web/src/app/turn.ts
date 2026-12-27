// The game: one pull request is one turn (build, inspect, result, accepted).
import type { Action, Phase, Turn } from '../types';
import type { App } from './app';
import { toast } from '../ui/dom';
import { canFinish, crewsLeft, needsDecision } from '../logic/turnRules';
import { ApiError } from '../data/source';
import { flyToBox, flyToSel } from './camera';
import { changeBox } from '../logic/changes';
import { planBox, planLines, unionBox } from '../logic/planChanges';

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
  private auto: number | null = null;

  constructor(private app: App) {}

  get autoPlaying(): boolean { return this.auto !== null; }

  clear(): void {
    this.stopAuto();
    this.turn = null;
    this.step = 0;
    this.whole = false;
    this.planFocus = null;
  }

  async open(prId: string, quiet = false): Promise<void> {
    const t = await this.app.source.turn(this.app.key, prId);
    this.stopAuto();
    this.turn = t;
    this.step = 0;
    // a turn opens on the footprint of the whole PR; the steps then focus one by one
    this.whole = true;
    this.panelDismissed = false;
    this.app.sel = null;
    this.app.sync();
    this.flyToSite();
    if (!quiet) toast(`Tura: ${t.pr.number ? '#' + t.pr.number + ' ' : ''}${t.pr.title}`);
  }

  close(): void {
    this.clear();
    this.app.sel = null;
    this.app.sync();
    this.app.tour.onTurnClosed();
  }

  setStep(i: number): void {
    if (!this.turn) return;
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
    if (!this.turn) return;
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
      this.turn = await fn();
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
    const box = unionBox(changeBox(this.turn, (id) => this.app.idx?.building(id)), planBox(planLines(this.turn.plan)));
    if (box) flyToBox(this.app, box[0], box[1], box[2], box[3], 75);
  }

  /** Fly to one line of the plan (a dependency or resource use picked from the card or a sign) and keep it bright. */
  focusPlan(key: string | null): void {
    this.planFocus = key;
    this.app.sel = null;
    this.app.sync();
    const line = key ? planLines(this.turn?.plan ?? null).find((l) => l.key === key) : undefined;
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

