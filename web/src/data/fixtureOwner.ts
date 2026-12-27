// Owner's view of the invented shop beyond the scores: the walk (tour), the land-use plan (flow rules) and the
// chronicle, computed locally the way the server does it (docs/contract.md, "Tour", "Flow rules", "Chronicle").
import type { AreaInsight, Chronicle, ChronicleWeek, Flow, FlowRule, Insights, Outcome, Plan, Stop, World } from '../types';
import { flowTone, flowWeight } from '../logic/flows';
import { hashStr } from '../logic/rng';
import { FIXTURE_PRS, fixtureTurn } from './fixtureTurn';

export interface StopRating { rating: 'useful' | 'noise'; at: string }

const ruleOf = (rules: FlowRule[], f: Flow) => (f.fromAreaId && f.toAreaId ? rules.find((r) => r.fromAreaId === f.fromAreaId && r.toAreaId === f.toAreaId) : undefined);

/** `GET .../plan` of the fixture: undecided = flagged area flows without a rule; forbidden = existing flows with a forbid rule. */
export function fixturePlan(world: World, rules: FlowRule[]): Plan {
  const area = world.flows.filter((f) => f.fromAreaId && f.toAreaId);
  return {
    rules: rules.map((r) => ({ ...r })),
    forbidden: area.filter((f) => ruleOf(rules, f)?.verdict === 'forbid').map((f) => f.id),
    undecided: area.filter((f) => f.flags.length && !ruleOf(rules, f)).map((f) => f.id),
  };
}

/** Flows that count as flagged for scores: flagged without an allow rule, and every forbidden flow (twice). */
export function countedFlows(flows: Flow[], rules: FlowRule[]): Flow[] {
  const out: Flow[] = [];
  for (const f of flows) {
    const r = ruleOf(rules, f);
    if (r?.verdict === 'forbid') out.push(f, f);
    else if (f.flags.length && r?.verdict !== 'allow') out.push(f);
  }
  return out;
}

const pl = (n: number, one: string, few: string, many: string) => {
  const m10 = n % 10, m100 = n % 100;
  return n === 1 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many;
};
const FLAG_PL: Record<string, string> = { mutual: 'wzajemny', cycle: 'cykl', 'cross-city': 'między miastami', upward: 'pod prąd warstw' };

/**
 * The walk: open decisions (oldest first, at most 2), one agent-trouble site, one flow (a forbidden one that still
 * exists first, then the strongest undecided flagged flow), critical estates (at most 2), filled with bad estates up to
 * 5 stops, then one spot check of an `ok` estate that changed, chosen by the date. Stops rated `noise` stay away 14 days.
 */
export function fixtureTour(world: World, ins: Pick<Insights, 'decisions' | 'sites' | 'areas' | 'days'>, rules: FlowRule[], ratings: Record<string, StopRating>, now: Date): Stop[] {
  const name = (id: string | null) => world.areas.find((a) => a.id === id)?.path ?? '?';
  const quiet = (id: string) => { const r = ratings[id]; return r?.rating === 'noise' && now.getTime() - Date.parse(r.at) < 14 * 864e5; };
  const rated = (id: string) => ratings[id]?.rating ?? null;
  const base = { areaId: null, buildingId: null, flowId: null, prId: null, decisionId: null } as const;
  const out: Stop[] = [];
  const push = (s: Omit<Stop, 'rating'>) => { if (!quiet(s.id)) out.push({ ...s, rating: rated(s.id) }); };
  for (const d of [...ins.decisions].sort((a, b) => (b.ageHours ?? 0) - (a.ageHours ?? 0)).slice(0, 2)) {
    push({ ...base, id: 'decision:' + d.id, kind: 'decision', title: d.question, decisionId: d.id, prId: d.prId, areaId: d.areaIds[0] ?? null,
      reason: `Pytanie czeka od ${Math.round(d.ageHours ?? 0)} h i bez Twojej odpowiedzi agenci stoją.`,
      actions: d.prId ? ['open-decision', 'open-turn', 'look'] : ['open-decision', 'look'] });
  }
  const trouble = ins.sites.find((s) => s.status === 'ci-failing' || s.status === 'conflict' || s.fixups >= 3);
  if (trouble) {
    push({ ...base, id: 'site:' + trouble.prId, kind: 'agent-trouble', title: `PR #${trouble.number}: agenci utknęli`, prId: trouble.prId,
      areaId: trouble.areaIds[0] ?? null, buildingId: trouble.buildingIds[0] ?? null,
      reason: `${trouble.fixups} ${pl(trouble.fixups, 'poprawka', 'poprawki', 'poprawek')} za nami, CI nadal czerwone, koszt dotąd ${trouble.costUsd.toFixed(2).replace('.', ',')} USD.`,
      actions: ['open-turn', 'look'] });
  }
  const areaFlows = world.flows.filter((f) => f.fromAreaId && f.toAreaId);
  const forbidden = areaFlows.filter((f) => ruleOf(rules, f)?.verdict === 'forbid');
  const undecided = areaFlows.filter((f) => f.flags.length && !ruleOf(rules, f))
    .sort((a, b) => (flowTone(b.flags) === 'bad' ? 1 : 0) - (flowTone(a.flags) === 'bad' ? 1 : 0) || b.flags.length - a.flags.length || flowWeight(b) - flowWeight(a) || (a.id < b.id ? -1 : 1));
  const flow = forbidden[0] ?? undecided[0];
  if (flow) {
    const isForbidden = forbidden.includes(flow);
    push({ ...base, id: 'flow:' + flow.id, kind: 'flow', flowId: flow.id, areaId: flow.fromAreaId,
      title: `Zależność ${name(flow.fromAreaId)} → ${name(flow.toAreaId)}: ${isForbidden ? 'zakazana, a wciąż istnieje' : flow.flags.map((x) => FLAG_PL[x]).join(', ')}`,
      reason: isForbidden ? `Zakazałeś tego kierunku, a wciąż biegnie tu ${flow.imports} ${pl(flow.imports, 'import', 'importy', 'importów')}; zleć usunięcie albo cofnij zakaz.`
        : `${flow.imports} ${pl(flow.imports, 'import', 'importy', 'importów')} (w drugą stronę ${areaFlows.find((x) => x.fromAreaId === flow.toAreaId && x.toAreaId === flow.fromAreaId)?.imports ?? 0}); zdecyduj raz, czy ten kierunek jest dozwolony, a pytanie nie wróci.`,
      actions: isForbidden ? ['order-refactor', 'allow-flow', 'look'] : ['allow-flow', 'forbid-flow', 'look'] });
  }
  const est = (a: AreaInsight, lvl: string) => ({ ...base, id: 'area:' + a.areaId, kind: 'critical-area' as const, areaId: a.areaId,
    title: `Osiedle ${name(a.areaId)}: ${lvl} (wynik ${a.score})`, reason: a.reasons[0] ?? '', actions: ['order-refactor', 'look'] as Stop['actions'] });
  const sorted = [...ins.areas].sort((a, b) => b.score - a.score);
  for (const a of sorted.filter((x) => x.level === 'critical').slice(0, 2)) push(est(a, 'krytyczne'));
  for (const a of sorted.filter((x) => x.level === 'bad')) { if (out.length >= 5) break; push(est(a, 'złe')); }
  out.splice(5);
  const okChanged = ins.areas.filter((a) => a.level === 'ok' && a.raw.changedLines > 0).sort((a, b) => (a.areaId < b.areaId ? -1 : 1));
  if (okChanged.length) {
    const a = okChanged[hashStr(now.toISOString().slice(0, 10)) % okChanged.length];
    push({ ...base, id: 'spot:' + a.areaId, kind: 'spot-check', areaId: a.areaId, title: `Kontrola wyrywkowa: ${name(a.areaId)}`,
      reason: `Osiedle wygląda zdrowo (wynik ${a.score}), ale zmieniło się w ostatnich ${ins.days} dniach (${a.raw.changedLines} linii, ${a.raw.prs} PR); sprawdź, czy zielone nie kłamie.`,
      prId: a.prIds[0] ?? null, actions: ['look'] });
  }
  return out;
}

/** Twelve invented weeks of agent work, oldest first, ending in the week of `now`. */
export function fixtureChronicle(world: World, weeks: number, now: Date): Chronicle {
  const monday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  const estates = world.areas.filter((a) => a.depth <= 1 && a.buildings >= 3);
  const estateOf = (areaId: string): string | null => {
    let a = world.areas.find((x) => x.id === areaId);
    while (a && !estates.some((e) => e.id === a!.id)) a = world.areas.find((x) => x.id === a!.parentId);
    return a?.id ?? null;
  };
  const prsByWeek = new Map<string, typeof FIXTURE_PRS>();
  const startOf = (iso: string) => { const d = new Date(iso); d.setUTCHours(0, 0, 0, 0); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); };
  for (const p of FIXTURE_PRS) { const k = startOf(p.updatedAt); prsByWeek.set(k, [...(prsByWeek.get(k) ?? []), p]); }
  const worst = (a: Outcome, b: Outcome): Outcome => (a === 'trouble' || b === 'trouble' ? 'trouble' : a === 'rework' || b === 'rework' ? 'rework' : 'clean');
  const out: ChronicleWeek[] = [];
  for (let i = weeks - 1; i >= 0; i--) {
    const d = new Date(monday); d.setUTCDate(d.getUTCDate() - 7 * i);
    const start = d.toISOString().slice(0, 10);
    const h = hashStr(start);
    // a quiet start, a busy middle, the real fixture PRs at the end
    const n = i > 8 ? h % 3 : 3 + (h % 9);
    const known = prsByWeek.get(start) ?? [];
    const picks = estates.filter((_, k) => (h >> (k % 16)) & 1).slice(0, 2 + (h % 5));
    const areas = new Map<string, { files: number; prs: number; outcome: Outcome }>();
    picks.forEach((a, k) => areas.set(a.id, { files: 1 + ((h >> k) % 6), prs: 1 + (k % 3), outcome: (['clean', 'clean', 'rework', 'clean', 'trouble'] as Outcome[])[(h + k) % 5] }));
    const fromPrs: string[] = [];
    for (const p of known) {
      const bids = (fixtureTurn(p.id)?.steps ?? []).flatMap((st) => st.changes.map((c) => c.buildingId)).filter((x): x is string => !!x && world.buildings.some((b) => b.id === x));
      fromPrs.push(...bids);
      for (const bid of bids) {
        const est = estateOf(world.buildings.find((b) => b.id === bid)!.areaId);
        if (!est) continue;
        const cur = areas.get(est);
        areas.set(est, { files: (cur?.files ?? 0) + 1, prs: (cur?.prs ?? 0) + 1, outcome: worst(cur?.outcome ?? 'clean', p.outcome ?? 'clean') });
      }
    }
    if (n === 0 && !known.length) areas.clear();
    const prs = n === 0 && !known.length ? 0 : n + known.length;
    const touched = new Set([...areas.keys()]);
    const buildingIds = [...new Set([...fromPrs, ...world.buildings.filter((b) => [...touched].some((a) => b.areaId === a || world.areas.find((x) => x.id === b.areaId)?.parentId === a))
      .filter((_, k) => (h >> (k % 11)) & 1).map((b) => b.id)])].slice(0, 150);
    const cost = Math.round((prs * (1.2 + (h % 7) * 0.4)) * 100) / 100;
    const top = [...known].sort((a, b) => (b.costUsd ?? 0) - (a.costUsd ?? 0)).slice(0, 5)
      .map((p) => ({ prId: p.id, number: p.number, title: p.title, costUsd: p.costUsd ?? 0, fixups: p.fixups ?? 0, outcome: p.outcome ?? 'clean' as Outcome }));
    out.push({ start, prs, costUsd: cost, fixups: Math.round(prs * ((h % 5) / 4)), failedWork: h % 3 === 0 ? 1 : 0,
      areas: [...areas].map(([areaId, v]) => ({ areaId, ...v })), buildingIds, top });
  }
  return { weeks: out };
}
