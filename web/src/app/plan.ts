// The land-use plan in the app: loaded with the insights, rule states per flow for the map, and the owner's
// decisions (allow, forbid, undo). After a change both the plan and the insights are reloaded (scores change).
import type { Flow, FlowRule, Plan } from '../types';
import type { App } from './app';
import { ruleFor, ruleStates, type RuleState } from '../logic/plan';
import { toast } from '../ui/dom';
import { isMissingEndpoint } from '../data/source';

export class PlanController {
  data: Plan | null = null;
  states = new Map<string, RuleState>();
  busy = false;
  private seq = 0;

  constructor(private app: App) {}

  get available(): boolean { return !!this.data && !!this.app.source.setRule; }

  clear(): void { this.seq++; this.set(null); }

  async load(): Promise<void> {
    const src = this.app.source, key = this.app.key;
    if (!src.plan || !key) return;
    const seq = ++this.seq;
    try {
      const p = await src.plan(key);
      if (seq === this.seq) { this.set(p); void this.app.turnCtl.rulesChanged(false); }
    } catch (e) {
      if (seq === this.seq && isMissingEndpoint(e)) this.set(null);
    }
  }

  private set(p: Plan | null): void {
    this.data = p;
    this.states = this.app.world ? ruleStates(this.app.world.flows, p) : new Map();
  }

  rule(f: Pick<Flow, 'fromAreaId' | 'toAreaId'>): FlowRule | null { return this.data ? ruleFor(this.data.rules, f) : null; }
  state(flowId: string): RuleState { return this.states.get(flowId) ?? 'none'; }

  /** Allow or forbid the flow's direction (one rule per ordered pair; the same pair again replaces it). */
  async decide(f: Flow, verdict: 'allow' | 'forbid', note = ''): Promise<boolean> {
    const src = this.app.source;
    if (!src.setRule || !f.fromAreaId || !f.toAreaId || this.busy) return false;
    return this.run(() => src.setRule!(this.app.key, { fromAreaId: f.fromAreaId!, toAreaId: f.toAreaId!, verdict, note: note.trim() }),
      () => { this.app.tour.noteRule(f.id, verdict); toast(verdict === 'allow' ? 'Dopuszczone: ten kierunek nie będzie już pytaniem.' : 'Zakazane: dopóki ta zależność istnieje, wraca jako naruszenie.'); });
  }

  async undo(f: Flow): Promise<boolean> {
    const src = this.app.source, r = this.rule(f);
    if (!src.deleteRule || !r || this.busy) return false;
    return this.run(() => src.deleteRule!(this.app.key, r.id), () => { this.app.tour.noteRule(f.id, 'undo'); toast('Decyzja cofnięta.'); });
  }

  private async run(call: () => Promise<Plan>, ok: () => void): Promise<boolean> {
    this.busy = true;
    this.app.sync();
    try {
      this.set(await call());
      ok();
      // an open PR shows the decision at once (a direction just forbidden breaks the owner's rule there)
      void this.app.turnCtl.rulesChanged(true);
      // scores, the ranking and the tour change with the plan
      await this.app.insights.load();
      return true;
    } catch (e) {
      toast('Nie udało się zapisać decyzji: ' + ((e as Error).message ?? e), 'error');
      return false;
    } finally {
      this.busy = false;
      this.app.sync();
    }
  }
}
