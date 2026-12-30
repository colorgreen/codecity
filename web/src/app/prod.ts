// Prod mode (docs/contract.md, "Prod mode: actions executed by Friday"): the switch, the token, what Friday waits for
// on the open PR, and running a plan of actions after the owner confirmed it. Off: everything as before.
import type { App } from './app';
import type { IssueDraft, OwnerDecision, Phase } from '../types';
import { ApiError } from '../data/source';
import { toast } from '../ui/dom';
import { ProdUi } from '../ui/prodMode';
import {
  acceptPlan, availability, decisionPlan, dropToken, finishPlan, readOn, readToken, refactorPlan, saveOn, saveToken,
  type FridayTargets, type KV, type ProdPlan, type ProdStatus,
} from '../logic/prod';

const store = (which: 'localStorage' | 'sessionStorage'): KV | null => { try { return window[which]; } catch { return null; } };

export class ProdController {
  on = false;
  status: ProdStatus | null = null;
  targets: FridayTargets | null = null;
  busy = false;
  /** the answer to a decision being confirmed or sent */
  answering: { id: string; key: string } | null = null;
  private targetsFor: string | null = null;
  private loading: string | null = null;
  private wantOn = readOn(store('sessionStorage'));
  ui: ProdUi;

  constructor(root: HTMLElement, private app: App) {
    this.ui = new ProdUi(root, this);
  }

  get available(): { enabled: boolean; tip: string } { return availability(this.status); }
  /** What Friday waits for on the open PR (null before it was read, or for another PR). */
  get current(): FridayTargets | null { const t = this.app.turnCtl.turn; return t && this.targetsFor === t.pr.id ? this.targets : null; }

  /** A project was opened: its availability and history. A switch left on in this tab stays on when still possible. */
  async load(key: string): Promise<void> {
    this.status = null;
    this.targets = null;
    this.targetsFor = null;
    try { this.status = (await this.app.source.prodStatus?.(key)) ?? null; } catch { this.status = null; }
    if (this.app.key !== key) return;
    this.setOn(this.available.enabled && this.wantOn && !!readToken(store('localStorage')));
  }

  /** A refused or missing token: forget it and switch off (the next switch-on asks again). */
  forgetToken(): void { dropToken(store('localStorage')); this.setOn(false); }

  /** Read the availability and the history again (after an action sent from elsewhere, e.g. "Zgłoś do Friday"). */
  async reloadStatus(): Promise<void> {
    const key = this.app.key;
    try { const s = (await this.app.source.prodStatus?.(key)) ?? null; if (this.app.key === key && s) this.status = s; } catch { /* the history waits */ }
    this.ui.render();
  }

  private setOn(on: boolean): void {
    this.on = on;
    saveOn(store('sessionStorage'), on);
    this.wantOn = on;
    if (!on) { this.targets = null; this.targetsFor = null; }
    this.app.sync();
    this.ui.render();
  }

  /** The checkbox: on asks for the token (once; it is kept in this browser) and checks it with the server. */
  async toggle(want: boolean): Promise<void> {
    if (!want) { this.setOn(false); toast('Tryb prod wyłączony: decyzje zapisują się tylko w Code City.'); return; }
    if (!this.available.enabled || !this.app.source.prodCheckToken) { this.ui.render(); return; }
    let token = readToken(store('localStorage'));
    for (;;) {
      if (!token) {
        token = await this.ui.askToken();
        if (!token) { this.ui.render(); return; }
      }
      try {
        const r = await this.app.source.prodCheckToken(this.app.key, token);
        if (!r.ok) { toast(r.reason ?? 'Tryb prod jest niedostępny dla tego projektu.', 'error'); this.ui.render(); return; }
        saveToken(store('localStorage'), token);
        this.setOn(true);
        toast('Tryb prod włączony: akcje oznaczone na czerwono wykona Friday, każda po potwierdzeniu.');
        return;
      } catch (e) {
        if (e instanceof ApiError && e.code === 'prod_token') { dropToken(store('localStorage')); token = null; this.ui.tokenError = 'Zły token. Wpisz go ponownie.'; continue; }
        toast('Nie udało się włączyć trybu prod: ' + (e as Error).message, 'error');
        this.ui.render();
        return;
      }
    }
  }

  /** Called on every redraw: fetches what Friday waits for on the open PR once per PR while prod mode is on. */
  render(): void {
    const t = this.app.turnCtl.turn;
    if (this.on && t && this.targetsFor !== t.pr.id && this.loading !== t.pr.id) void this.refreshTargets();
    this.ui.render();
  }

  async refreshTargets(): Promise<FridayTargets | null> {
    const t = this.app.turnCtl.turn;
    if (!this.on || !t || !this.app.source.prodTargets) return null;
    const id = t.pr.id;
    this.loading = id;
    try {
      const got = await this.app.source.prodTargets(this.app.key, id);
      if (this.app.turnCtl.turn?.pr.id === id) { this.targets = got; this.targetsFor = id; }
      return got;
    } catch {
      return null;
    } finally {
      if (this.loading === id) this.loading = null;
      this.app.sync();
    }
  }

  /** What saving the review's decisions (`result`) or approving it (`accepted`) would make Friday do now (from the last
   *  targets; null when prod mode is off). */
  planFor(phase: Phase): ProdPlan | null {
    const t = this.app.turnCtl.turn;
    if (!this.on || !t) return null;
    const tg = this.current;
    if (phase === 'result') return finishPlan(t, tg);
    if (phase === 'accepted') return acceptPlan(t, tg);
    return null;
  }

  /**
   * Before the review moves to `phase`: in prod mode the plan for Friday is confirmed and run first. Returns where the
   * step went ('friday' sent, 'local' nothing for Friday) or null to stop (cancelled or failed: nothing moves).
   */
  async beforePhase(phase: Phase): Promise<'friday' | 'local' | null> {
    if (!this.on || (phase !== 'result' && phase !== 'accepted')) return 'local';
    await this.refreshTargets();                   // the plan from Friday's current state, not from the last look
    const plan = this.planFor(phase);
    if (!plan || !plan.steps.length) return 'local';
    return (await this.run(plan)) ? 'friday' : null;
  }

  async answerDecision(d: OwnerDecision, key: string): Promise<void> {
    if (this.busy) return;
    this.answering = { id: d.id, key };
    this.app.sync();                               // the clicked answer shows it was taken
    let sent = false;
    try { sent = await this.run(decisionPlan(d, key, this.status)); } finally { this.answering = null; }
    if (!sent) { this.app.sync(); return; }
    // answered: its card and its mark leave the map at once, not with the next refresh
    this.app.insights.markAnswered(d.id);
    if (this.app.sel?.t === 'dec' && this.app.sel.id === d.id) this.app.deselect();
    else this.app.sync();
    void this.app.insights.load();
  }

  async orderRefactor(areaId: string, areaName: string, draft: IssueDraft | null): Promise<boolean> {
    return this.run(refactorPlan(areaId, areaName, draft, this.status));
  }

  /** Confirm the plan with the owner, then send its steps one by one; the first failure stops it. */
  async run(plan: ProdPlan): Promise<boolean> {
    if (!plan.steps.length) { if (plan.localReason) toast(plan.localReason); return false; }
    if (this.busy || !this.app.source.prodAct) return false;
    if (!(await this.ui.confirm(plan))) return false;
    const token = readToken(store('localStorage'));
    if (!token) { this.setOn(false); toast('Brak tokenu trybu prod: włącz go ponownie.', 'error'); return false; }
    this.busy = true;
    this.app.sync();
    let ok = true;
    try {
      for (const st of plan.steps) {
        try {
          const r = await this.app.source.prodAct(this.app.key, { kind: st.kind, ...st.body }, token);
          toast('Friday: ' + r.summary);
        } catch (e) {
          ok = false;
          if (e instanceof ApiError && e.code === 'prod_token') { dropToken(store('localStorage')); this.setOn(false); toast('Zły token trybu prod: tryb wyłączony, włącz go ponownie.', 'error'); }
          else toast(`${st.title}: ${(e as Error).message}`, 'error');
          break;
        }
      }
    } finally {
      this.busy = false;
      try { this.status = (await this.app.source.prodStatus?.(this.app.key)) ?? this.status; } catch { /* the history waits */ }
      this.targetsFor = null;
      this.app.sync();
    }
    return ok;
  }
}
