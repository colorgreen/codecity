// The chronicle ("Kronika"), pure: one bar per week (height = PRs, a thin line = cost, stacked by outcome share), the
// selection of a week on the map (touched buildings, estates tinted by that week's outcome) and the estates touched in
// two weeks in a row (repeat work).
import type { ChronicleWeek, Outcome, OutcomeCounts } from '../types';

export const OUTCOMES: Outcome[] = ['clean', 'rework', 'trouble'];
export const OUTCOME_LABEL: Record<Outcome, string> = { clean: 'czysto', rework: 'poprawki', trouble: 'kłopoty' };
export const OUTCOME_COL: Record<Outcome, string> = { clean: '#7f9f86', rework: '#e0a02a', trouble: '#c8372d' };

export interface WeekBar {
  start: string; label: string; prs: number; costUsd: number;
  /** 0..1 of the busiest week */
  height: number; cost: number;
  /** outcome shares (sum 1, or all 0 for an empty week) */
  shares: Record<Outcome, number>;
  /** PRs by outcome as the server counted them, or null when the shares are an estimate */
  counts: OutcomeCounts | null;
  empty: boolean;
}

const MONTHS = ['sty', 'lut', 'mar', 'kwi', 'maj', 'cze', 'lip', 'sie', 'wrz', 'paź', 'lis', 'gru'];
export function weekLabel(start: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(start);
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]}` : start;
}

/** Shares (sum 1) of exact outcome counts, or null when there are none to share. */
export function exactShares(c: OutcomeCounts | undefined): Record<Outcome, number> | null {
  if (!c) return null;
  const sum = c.clean + c.rework + c.trouble;
  return sum > 0 ? { clean: c.clean / sum, rework: c.rework / sum, trouble: c.trouble / sum } : null;
}

/**
 * Shares of the week's PRs by outcome. A newer server sends the exact counts (`outcomes`); for an older one they are
 * estimated from the week's counters: failed work marks trouble, fixups rework (each capped by the PRs left), the rest
 * is clean. Without PR counts the estates' outcomes (weighted by their PRs) stand in.
 */
export function outcomeShares(w: Pick<ChronicleWeek, 'areas' | 'top'> & Partial<Pick<ChronicleWeek, 'prs' | 'fixups' | 'failedWork' | 'outcomes'>>): Record<Outcome, number> {
  const exact = exactShares(w.outcomes);
  if (exact) return exact;
  const s: Record<Outcome, number> = { clean: 0, rework: 0, trouble: 0 };
  const prs = w.prs ?? 0;
  if (prs > 0 && w.failedWork !== undefined && w.fixups !== undefined) {
    const trouble = Math.min(prs, Math.max(0, w.failedWork));
    const rework = Math.min(prs - trouble, Math.max(0, w.fixups));
    return { trouble: trouble / prs, rework: rework / prs, clean: (prs - trouble - rework) / prs };
  }
  const src = w.areas.length ? w.areas.map((a) => [a.outcome, Math.max(1, a.prs)] as const) : w.top.map((t) => [t.outcome, 1] as const);
  let sum = 0;
  for (const [o, n] of src) { s[o] += n; sum += n; }
  if (sum) for (const o of OUTCOMES) s[o] /= sum;
  return s;
}

export function chronicleBars(weeks: ChronicleWeek[]): WeekBar[] {
  const maxPrs = Math.max(1, ...weeks.map((w) => w.prs)), maxCost = Math.max(0, ...weeks.map((w) => w.costUsd));
  return weeks.map((w) => ({
    start: w.start, label: weekLabel(w.start), prs: w.prs, costUsd: w.costUsd,
    height: w.prs / maxPrs, cost: maxCost > 0 ? w.costUsd / maxCost : 0,
    shares: outcomeShares(w), counts: exactShares(w.outcomes) ? w.outcomes! : null, empty: w.prs === 0 && !w.areas.length,
  }));
}

/** The week shown when the chronicle opens: the latest with any work. */
export function defaultWeek(weeks: ChronicleWeek[]): number {
  for (let i = weeks.length - 1; i >= 0; i--) if (weeks[i].prs > 0 || weeks[i].areas.length) return i;
  return weeks.length - 1;
}

/** Estates touched in both weeks. */
export function repeatAreas(a: ChronicleWeek | undefined, b: ChronicleWeek | undefined): Set<string> {
  if (!a || !b) return new Set();
  const inB = new Set(b.areas.map((x) => x.areaId));
  return new Set(a.areas.filter((x) => inB.has(x.areaId)).map((x) => x.areaId));
}

export interface WeekView { buildings: Set<string>; outcome: Map<string, Outcome>; repeat: Set<string>; counts: Map<string, OutcomeCounts> }
/** What the map shows for the selected week (with `compare`, the estates also touched the week before). */
export function weekView(weeks: ChronicleWeek[], index: number, compare: boolean): WeekView {
  const w = weeks[index];
  if (!w) return { buildings: new Set(), outcome: new Map(), repeat: new Set(), counts: new Map() };
  return {
    buildings: new Set(w.buildingIds),
    outcome: new Map(w.areas.map((a) => [a.areaId, a.outcome])),
    repeat: compare ? repeatAreas(w, weeks[index - 1]) : new Set(),
    counts: new Map(w.areas.filter((a) => a.outcomes).map((a) => [a.areaId, a.outcomes!])),
  };
}

/** Next week while playing, or null at the end. */
export function playNext(index: number, n: number): number | null { return index + 1 < n ? index + 1 : null; }

/**
 * The calm ground tint of an estate in the chronicle's week: a light wash by its outcome (the lit buildings of the
 * week stay the main signal); estates the agents did not touch that week are greyed a little.
 */
export function chronicleGround(o: Outcome | undefined): { color: number; mix: number } {
  if (o === 'trouble') return { color: 0xc96a5e, mix: 0.34 };
  if (o === 'rework') return { color: 0xd8b46a, mix: 0.28 };
  if (o === 'clean') return { color: 0x9fbaa2, mix: 0.22 };
  return { color: 0xa8a49a, mix: 0.35 };
}

