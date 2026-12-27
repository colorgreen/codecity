// The chronicle ("Kronika"), pure: one bar per week (height = PRs, a thin line = cost, stacked by outcome share), the
// selection of a week on the map (touched buildings, estates tinted by that week's outcome) and the estates touched in
// two weeks in a row (repeat work).
import type { ChronicleWeek, Outcome } from '../types';

export const OUTCOMES: Outcome[] = ['clean', 'rework', 'trouble'];
export const OUTCOME_LABEL: Record<Outcome, string> = { clean: 'czysto', rework: 'poprawki', trouble: 'kłopoty' };
export const OUTCOME_COL: Record<Outcome, string> = { clean: '#7f9f86', rework: '#e0a02a', trouble: '#c8372d' };

export interface WeekBar {
  start: string; label: string; prs: number; costUsd: number;
  /** 0..1 of the busiest week */
  height: number; cost: number;
  /** outcome shares (sum 1, or all 0 for an empty week) */
  shares: Record<Outcome, number>;
  empty: boolean;
}

const MONTHS = ['sty', 'lut', 'mar', 'kwi', 'maj', 'cze', 'lip', 'sie', 'wrz', 'paź', 'lis', 'gru'];
export function weekLabel(start: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(start);
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]}` : start;
}

/**
 * Shares of the week's PRs by outcome. The week carries no per-outcome PR counts, so they are estimated from its
 * counters: failed work marks trouble, fixups rework (each capped by the PRs left), the rest is clean. Without PR
 * counts the estates' outcomes (weighted by their PRs) stand in.
 */
export function outcomeShares(w: Pick<ChronicleWeek, 'areas' | 'top'> & Partial<Pick<ChronicleWeek, 'prs' | 'fixups' | 'failedWork'>>): Record<Outcome, number> {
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
    shares: outcomeShares(w), empty: w.prs === 0 && !w.areas.length,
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

export interface WeekView { buildings: Set<string>; outcome: Map<string, Outcome>; repeat: Set<string> }
/** What the map shows for the selected week (with `compare`, the estates also touched the week before). */
export function weekView(weeks: ChronicleWeek[], index: number, compare: boolean): WeekView {
  const w = weeks[index];
  if (!w) return { buildings: new Set(), outcome: new Map(), repeat: new Set() };
  return {
    buildings: new Set(w.buildingIds),
    outcome: new Map(w.areas.map((a) => [a.areaId, a.outcome])),
    repeat: compare ? repeatAreas(w, weeks[index - 1]) : new Set(),
  };
}

/** Next week while playing, or null at the end. */
export function playNext(index: number, n: number): number | null { return index + 1 < n ? index + 1 : null; }
