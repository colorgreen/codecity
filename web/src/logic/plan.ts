// The land-use plan applied to the flows: which flows the owner allowed, forbade, or still has to decide. Pure.
import type { Flow, FlowRule, Plan } from '../types';
import { flowTone, flowWeight } from './flows';

export type RuleState = 'allowed' | 'forbidden' | 'undecided' | 'none';

/** The owner's rule for a flow (one per ordered pair of areas), if any. */
export function ruleFor(rules: FlowRule[], f: Pick<Flow, 'fromAreaId' | 'toAreaId'>): FlowRule | null {
  if (!f.fromAreaId || !f.toAreaId) return null;
  return rules.find((r) => r.fromAreaId === f.fromAreaId && r.toAreaId === f.toAreaId) ?? null;
}

/**
 * State of each flow under the plan: a rule wins (allowed / forbidden); a flagged flow without a rule is undecided
 * (also when the server lists it as undecided); everything else has no state.
 */
export function ruleStates(flows: Flow[], plan: Plan | null): Map<string, RuleState> {
  const out = new Map<string, RuleState>();
  if (!plan) return out;
  const undecided = new Set(plan.undecided), forbidden = new Set(plan.forbidden);
  for (const f of flows) {
    const r = ruleFor(plan.rules, f);
    if (r) out.set(f.id, r.verdict === 'allow' ? 'allowed' : 'forbidden');
    else if (forbidden.has(f.id)) out.set(f.id, 'forbidden');
    else if (undecided.has(f.id) || (f.flags.length && f.fromAreaId && f.toAreaId)) out.set(f.id, 'undecided');
    else out.set(f.id, 'none');
  }
  return out;
}

/** Strength of a flagged flow for ordering: red before amber, more flags, then volume. */
export function flowStrength(f: Flow): number {
  const tone = flowTone(f.flags);
  return (tone === 'bad' ? 1e6 : tone === 'warn' ? 5e5 : 0) + f.flags.length * 1e4 + flowWeight(f);
}

export interface PlanSummary { allowed: number; forbiddenLive: number; undecided: Flow[] }
/** Counts for the "Plan" section: allowed rules, forbidden flows that still exist, undecided flows strongest first. */
export function planSummary(flows: Flow[], plan: Plan | null): PlanSummary {
  const st = ruleStates(flows, plan);
  const undecided = flows.filter((f) => st.get(f.id) === 'undecided').sort((a, b) => flowStrength(b) - flowStrength(a) || (a.id < b.id ? -1 : 1));
  return {
    allowed: plan ? plan.rules.filter((r) => r.verdict === 'allow').length : 0,
    forbiddenLive: flows.filter((f) => st.get(f.id) === 'forbidden').length,
    undecided,
  };
}
