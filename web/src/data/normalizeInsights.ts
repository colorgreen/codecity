// Makes whatever the server sends for /insights conform to the contract's Insights: missing lists become empty,
// numbers default to 0, unknown levels and statuses fall back to quiet values, the ranking keeps only known
// critical/bad estates. A body that is not an object yields null (the feature stays hidden).
import type { AreaInsight, AreaRaw, AttentionLevel, Chronicle, ChronicleWeek, DecisionOption, FlowRule, Insights, IssueDraft, Outcome, OutcomeCounts, OwnerDecision, Plan, ScoreParts, Site, SiteStatus, Stop } from '../types';
import { PART_KEYS } from '../logic/insights';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown, d = ''): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : d);
const strOrNull = (v: unknown): string | null => (typeof v === 'string' && v ? v : typeof v === 'number' ? String(v) : null);
const n = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() && Number.isFinite(+v) ? +v : d);
const nOrNull = (v: unknown): number | null => (v === null || v === undefined || v === '' ? null : Number.isFinite(n(v, NaN)) ? n(v) : null);
/** only an absolute http(s) link may become an href */
const httpUrl = (v: unknown): string | null => (typeof v === 'string' && /^https?:\/\/\S+$/i.test(v.trim()) ? v.trim() : null);
const ids = (v: unknown): string[] => arr(v).map((x) => strOrNull(x)).filter((x): x is string => !!x);

const LEVELS: AttentionLevel[] = ['critical', 'bad', 'watch', 'ok'];
const STATUSES: SiteStatus[] = ['waiting-owner', 'ci-failing', 'conflict', 'fixing', 'in-review', 'ready', 'open'];
const RAW_KEYS: (keyof AreaRaw)[] = ['nloc', 'buildings', 'changedLines', 'relChurn', 'overCc', 'bigFiles', 'tangles', 'flaggedFlows',
  'findingsConfirmed', 'findingsOpen', 'prs', 'fixups', 'failedWork', 'revertedFiles', 'riskEvents', 'costUsd', 'ownerDecisions', 'autoDecisions'];

function area(v: unknown): AreaInsight | null {
  if (!isObj(v) || !strOrNull(v.areaId)) return null;
  const p = isObj(v.parts) ? v.parts : {}, r = isObj(v.raw) ? v.raw : {};
  const parts = Object.fromEntries(PART_KEYS.map((k) => [k, Math.max(0, Math.min(1, n(p[k])))])) as unknown as ScoreParts;
  const raw = Object.fromEntries(RAW_KEYS.map((k) => [k, n(r[k])])) as unknown as AreaRaw;
  for (const k of ['reworkPerPr', 'questionsPerPr', 'findingsPerKloc'] as const) { const x = nOrNull(r[k]); if (x !== null) raw[k] = x; }
  const level = LEVELS.includes(v.level as AttentionLevel) ? (v.level as AttentionLevel) : 'ok';
  return {
    areaId: str(v.areaId), score: Math.max(0, Math.min(100, Math.round(n(v.score)))), level, parts, raw,
    reasons: arr(v.reasons).map((x) => str(x)).filter(Boolean).slice(0, 3),
    smellIds: ids(v.smellIds), flowIds: ids(v.flowIds), prIds: ids(v.prIds).slice(0, 20),
  };
}

function site(v: unknown): Site | null {
  if (!isObj(v) || !strOrNull(v.prId)) return null;
  return {
    prId: str(v.prId), number: nOrNull(v.number), title: str(v.title, str(v.prId)),
    status: STATUSES.includes(v.status as SiteStatus) ? (v.status as SiteStatus) : 'open',
    ciState: strOrNull(v.ciState), ciUrl: httpUrl(v.ciUrl), draft: v.draft === true, updatedAt: str(v.updatedAt),
    areaIds: ids(v.areaIds), buildingIds: ids(v.buildingIds).slice(0, 40), newFiles: n(v.newFiles), files: n(v.files),
    costUsd: n(v.costUsd), fixups: n(v.fixups), decisionIds: ids(v.decisionIds), foreign: v.foreign === true,
  };
}

function decision(v: unknown): OwnerDecision | null {
  if (!isObj(v) || !strOrNull(v.id)) return null;
  const options: DecisionOption[] = arr(v.options).map((o) => (isObj(o) ? { key: str(o.key), label: str(o.label, str(o.key)) } : { key: str(o), label: str(o) }))
    .filter((o) => o.key || o.label);
  const created = str(v.createdAt);
  const age = nOrNull(v.ageHours) ?? (created && !isNaN(Date.parse(created)) ? (Date.now() - Date.parse(created)) / 3.6e6 : null);
  return {
    id: str(v.id), kind: str(v.kind, 'question'), question: str(v.question), summary: str(v.summary), options,
    recommendation: strOrNull(v.recommendation), createdAt: created, ageHours: age === null ? null : Math.max(0, age),
    prNumber: nOrNull(v.prNumber), prId: strOrNull(v.prId), areaIds: ids(v.areaIds), buildingIds: ids(v.buildingIds), cityIds: ids(v.cityIds), foreign: v.foreign === true,
  };
}

function stop(v: unknown): Stop | null {
  if (!isObj(v) || !strOrNull(v.id)) return null;
  return {
    id: str(v.id), kind: (str(v.kind, 'spot-check') as Stop['kind']), title: str(v.title), reason: str(v.reason),
    areaId: strOrNull(v.areaId), buildingId: strOrNull(v.buildingId), flowId: strOrNull(v.flowId), prId: strOrNull(v.prId),
    decisionId: strOrNull(v.decisionId), actions: ids(v.actions) as Stop['actions'],
    rating: v.rating === 'useful' || v.rating === 'noise' ? v.rating : null,
  };
}

export function normalizeInsights(v: unknown): Insights | null {
  if (!isObj(v)) return null;
  const areas = arr(v.areas).map(area).filter((x): x is AreaInsight => !!x);
  const byId = new Map(areas.map((a) => [a.areaId, a]));
  const t = isObj(v.totals) ? v.totals : {}, ts = isObj(v.tourStats) ? v.tourStats : {};
  return {
    generatedAt: str(v.generatedAt), days: n(v.days, 30) || 30, hasFriday: v.hasFriday === true, sha: str(v.sha),
    areas,
    // the ranking names known estates of level critical or bad only, at most 12
    ranking: [...new Set(ids(v.ranking))].filter((id) => { const a = byId.get(id); return a && (a.level === 'critical' || a.level === 'bad'); }).slice(0, 12),
    sites: arr(v.sites).map(site).filter((x): x is Site => !!x),
    decisions: arr(v.decisions).map(decision).filter((x): x is OwnerDecision => !!x),
    tour: arr(v.tour).map(stop).filter((x): x is Stop => !!x),
    totals: {
      costUsd: n(t.costUsd), prs: n(t.prs), fixups: n(t.fixups), failedWork: n(t.failedWork), ownerDecisions: n(t.ownerDecisions),
      autoDecisions: n(t.autoDecisions), medianDecisionHours: nOrNull(t.medianDecisionHours),
    },
    tourStats: { rated: n(ts.rated), useful: n(ts.useful) },
  };
}

export function normalizeDraft(v: unknown, areaId: string): IssueDraft | null {
  if (!isObj(v) || (!str(v.title) && !str(v.body))) return null;
  return {
    title: str(v.title), body: str(v.body), type: str(v.type, 'improvement'), components: arr(v.components).map((x) => str(x)).filter(Boolean),
    areaId: str(v.areaId, areaId), files: arr(v.files).map((x) => str(x)).filter(Boolean),
  };
}

const OUTCOMES: Outcome[] = ['clean', 'rework', 'trouble'];
const outcome = (v: unknown): Outcome => (OUTCOMES.includes(v as Outcome) ? (v as Outcome) : 'clean');

/** `GET .../plan`: rules with both area ids and a known verdict; lists of flow ids. */
export function normalizePlan(v: unknown): Plan {
  const o = isObj(v) ? v : {};
  const rules: FlowRule[] = arr(o.rules).filter(isObj).map((r) => ({
    id: str(r.id), fromAreaId: str(r.fromAreaId), toAreaId: str(r.toAreaId),
    verdict: r.verdict === 'forbid' ? 'forbid' as const : 'allow' as const, note: str(r.note), createdAt: str(r.createdAt),
  })).filter((r) => r.id && r.fromAreaId && r.toAreaId);
  return { rules, forbidden: [...new Set(ids(o.forbidden))], undecided: [...new Set(ids(o.undecided))] };
}

/** `outcomes: {clean, rework, trouble}` when the server sends it (all three numbers, none negative), else nothing. */
function counts(v: unknown): { outcomes?: OutcomeCounts } {
  if (!isObj(v)) return {};
  const vals = [v.clean, v.rework, v.trouble];
  if (!vals.every((x) => typeof x === 'number' && Number.isFinite(x) && x >= 0)) return {};
  return { outcomes: { clean: v.clean as number, rework: v.rework as number, trouble: v.trouble as number } };
}

/** `GET .../chronicle`: weeks oldest first, counts default to 0. */
export function normalizeChronicle(v: unknown): Chronicle {
  const o = isObj(v) ? v : {};
  const weeks: ChronicleWeek[] = arr(o.weeks).filter(isObj).map((w) => ({
    start: str(w.start), prs: n(w.prs), costUsd: n(w.costUsd), fixups: n(w.fixups), failedWork: n(w.failedWork),
    ...counts(w.outcomes),
    areas: arr(w.areas).filter(isObj).map((a) => ({ areaId: str(a.areaId), files: n(a.files), prs: n(a.prs), outcome: outcome(a.outcome), ...counts(a.outcomes) })).filter((a) => a.areaId),
    buildingIds: ids(w.buildingIds).slice(0, 150),
    top: arr(w.top).filter(isObj).map((t) => ({ prId: str(t.prId), number: nOrNull(t.number), title: str(t.title), costUsd: n(t.costUsd), fixups: n(t.fixups), outcome: outcome(t.outcome) }))
      .filter((t) => t.prId).slice(0, 5),
  })).filter((w) => w.start);
  weeks.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
  return { weeks };
}
