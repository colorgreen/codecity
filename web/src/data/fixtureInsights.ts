// Owner's view for the invented shop: insights computed locally the way the server does it (ranked estates,
// percentile parts, levels under the attention budget), with invented framework data (PRs, fixups, cost, questions).
import type { Area, AreaInsight, AreaRaw, Flow, FlowRule, Insights, IssueDraft, OwnerDecision, ScoreParts, Site, Smell, World } from '../types';
import { assignLevels, LEVEL_LABEL, PART_KEYS, PART_WEIGHT as WEIGHTS, percentiles, rankedEstates, rankingOf, reworkOf, scoreOf } from '../logic/insights';
import { idOf } from './fixtureWorld';
import { FIXTURE_PRS } from './fixtureTurn';
import { countedFlows, fixtureTour, type StopRating } from './fixtureOwner';

/** Invented framework activity per estate path over the window (what Friday's database would say). */
interface Activity { changedLines: number; findings: number; findingsOpen: number; prs: string[]; fixups: number; failedWork: number; revertedFiles: number; riskEvents: number; costUsd: number; ownerDecisions: number; autoDecisions: number }
const A = (changedLines: number, findings: number, prs: string[], fixups: number, costUsd: number, extra: Partial<Activity> = {}): Activity =>
  ({ changedLines, findings, findingsOpen: 0, prs, fixups, failedWork: 0, revertedFiles: 0, riskEvents: 0, costUsd, ownerDecisions: 0, autoDecisions: 2, ...extra });

const ACTIVITY: Record<string, Activity> = {
  'api/app/orders': A(1480, 9, ['pr-43', 'pr-38', 'pr-35', 'pr-31'], 6.5, 14.2, { failedWork: 1.5, revertedFiles: 2, riskEvents: 1, ownerDecisions: 2.5, autoDecisions: 5.5, findingsOpen: 2 }),
  'api/app/cart': A(690, 7, ['pr-42', 'pr-36'], 3.5, 8.9, { failedWork: 1, ownerDecisions: 2, autoDecisions: 5, findingsOpen: 3 }),
  'web/src/features/checkout': A(410, 4, ['pr-39', 'pr-34'], 3, 5.1, { revertedFiles: 1, ownerDecisions: 1, autoDecisions: 3 }),
  'api/app/payments': A(260, 2, ['pr-38'], 2, 3.4, { autoDecisions: 3, riskEvents: 1 }),
  'web/src/features/cart': A(240, 3, ['pr-42'], 1, 2.6, { autoDecisions: 2 }),
  'api/app/core': A(150, 1, ['pr-35', 'pr-33'], 1, 2.1, { autoDecisions: 4 }),
  'api/app/orders/reports': A(220, 1, ['pr-43'], 3, 3.9, { failedWork: 1 }),
  'web/src/shared/ui': A(120, 1, ['pr-37'], 0, 1.2),
  'api/app/catalog/search': A(60, 0, ['pr-32'], 0, 0.8),
  'web/src/layouts': A(30, 0, ['pr-41'], 0, 0.4),
  'web/src/features/orders': A(90, 1, ['pr-40'], 0, 1.0),
};

const PR_NUM = (id: string) => Number(id.replace(/\D+/g, '')) || null;

/** Buildings of a ranked estate: its subtree without the subtrees of ranked estates below it. */
function estateBuildings(world: World, estate: Area, ranked: Set<string>): string[] {
  const under = (id: string): string[] => world.areas.filter((a) => a.parentId === id).flatMap((a) => (ranked.has(a.id) ? [] : [a.id, ...under(a.id)]));
  const areas = new Set([estate.id, ...under(estate.id)]);
  return world.buildings.filter((b) => areas.has(b.areaId)).map((b) => b.id);
}

export function buildFixtureInsights(world: World, now = new Date('2026-12-27T09:00:00Z'), opts: { rules?: FlowRule[]; ratings?: Record<string, StopRating> } = {}): Insights {
  const rules = opts.rules ?? [], ratings = opts.ratings ?? {};
  const counted = countedFlows(world.flows, rules);
  const estates = rankedEstates(world.areas);
  const rankedIds = new Set(estates.map((a) => a.id));
  const rows = estates.map((e) => {
    const bids = new Set(estateBuildings(world, e, rankedIds));
    const bs = world.buildings.filter((b) => bids.has(b.id));
    const areaSet = new Set(world.areas.filter((a) => bs.some((b) => b.areaId === a.id)).map((a) => a.id)).add(e.id);
    const smells = world.smells.filter((s) => s.buildingIds.some((id) => bids.has(id)) || s.areaIds.some((id) => areaSet.has(id)));
    const touches = (f: Flow) => (f.fromAreaId && areaSet.has(f.fromAreaId)) || (f.toAreaId && areaSet.has(f.toAreaId));
    const flows = counted.filter(touches);
    const act = ACTIVITY[e.path] ?? A(0, 0, [], 0, 0, { autoDecisions: 0 });
    const nloc = bs.reduce((s, b) => s + b.nloc, 0);
    const raw: AreaRaw = {
      nloc, buildings: bs.length, changedLines: act.changedLines, relChurn: nloc ? +(act.changedLines / nloc).toFixed(2) : 0,
      overCc: bs.filter((b) => b.maxCc > 10).length, bigFiles: bs.filter((b) => b.nloc > 400).length,
      tangles: smells.filter((s) => s.kind === 'tangle').length, flaggedFlows: flows.length,
      findingsConfirmed: act.findings, findingsOpen: act.findingsOpen, prs: act.prs.length, fixups: act.fixups, failedWork: act.failedWork,
      revertedFiles: act.revertedFiles, riskEvents: act.riskEvents, costUsd: act.costUsd, ownerDecisions: act.ownerDecisions, autoDecisions: act.autoDecisions,
    };
    return { e, raw, smells, flows, act };
  });
  const metric: Record<keyof ScoreParts, (r: AreaRaw) => number> = {
    churn: (r) => r.relChurn,
    complexity: (r) => (r.nloc ? (r.overCc * 1000) / r.nloc : 0) + (r.buildings ? (r.bigFiles * 10) / r.buildings : 0),
    tangle: (r) => r.tangles + r.flaggedFlows,
    findings: (r) => r.findingsConfirmed,
    rework: (r) => reworkOf(r),
    attention: (r) => r.ownerDecisions,
  };
  const pct = Object.fromEntries(PART_KEYS.map((k) => [k, percentiles(rows.map((r) => metric[k](r.raw)))])) as Record<keyof ScoreParts, number[]>;
  const scored = rows.map((r, i) => {
    const parts = Object.fromEntries(PART_KEYS.map((k) => [k, +pct[k][i].toFixed(2)])) as unknown as ScoreParts;
    return { ...r, parts, score: scoreOf(parts) };
  });
  const levels = assignLevels(scored.map((s) => ({ id: s.e.id, score: s.score })));
  const areas: AreaInsight[] = scored.map((s) => ({
    areaId: s.e.id, score: s.score, level: levels.get(s.e.id) ?? 'ok', parts: s.parts, raw: s.raw,
    reasons: reasonsOf(s.parts, s.raw, s.smells), smellIds: s.smells.map((x) => x.id), flowIds: [...new Set(s.flows.map((f) => f.id))],
    prIds: s.act.prs.filter((id) => FIXTURE_PRS.some((p) => p.id === id)).sort((a, b) => (PR_NUM(b) ?? 0) - (PR_NUM(a) ?? 0)),
  })).sort((a, b) => b.score - a.score);
  const est = (path: string) => world.areas.find((a) => a.path === path)?.id;
  const known = (paths: string[]) => paths.map(idOf).filter((id) => world.buildings.some((b) => b.id === id));
  const hours = (iso: string) => (now.getTime() - Date.parse(iso)) / 3.6e6;
  const decisions: OwnerDecision[] = [
    { id: 'dq-7', kind: 'zakres', question: 'Limit prób kodu rabatowego: na użytkownika czy na adres IP?',
      summary: 'Recenzja wykryła brak limitu prób przy POST /api/cart/discount. Agent pyta, czym ma liczyć próby, zanim doda limit.',
      options: [{ key: 'user', label: 'Na użytkownika' }, { key: 'ip', label: 'Na adres IP' }, { key: 'both', label: 'Oba limity' }], recommendation: 'both',
      createdAt: '2026-12-26T07:10:00Z', ageHours: 0, prNumber: 42, prId: 'pr-42', areaIds: [est('api/app/cart')!].filter(Boolean), cityIds: [],
      buildingIds: known(['api/app/cart/router.py', 'api/app/cart/discounts.py']) },
    { id: 'dq-9', kind: 'architektura', question: 'Czy raport może czytać zamówienia z pominięciem serwisu zamówień?',
      summary: 'Eksport CSV czyta tabelę zamówień bezpośrednio z repozytorium, bo serwis nie ma zapytania po dacie. Szybsze, ale omija reguły rabatów i zwrotów.',
      options: [{ key: 'allow', label: 'Pozwól na teraz' }, { key: 'service', label: 'Dodaj zapytanie w serwisie' }], recommendation: 'service',
      createdAt: '2026-12-26T19:30:00Z', ageHours: 0, prNumber: 43, prId: 'pr-43', areaIds: [est('api/app/orders/reports')!].filter(Boolean), cityIds: [],
      buildingIds: known(['api/app/orders/reports/exports.py', 'api/app/orders/repository.py']) },
    { id: 'dq-11', kind: 'proces', question: 'Scalać gotowe PR-y automatycznie także w piątek po 15:00?',
      summary: 'Dwa PR-y gotowe w piątek czekały do poniedziałku. Agent proponuje scalać, gdy CI jest zielone, a recenzja mówi „bierz”.',
      options: [{ key: 'yes', label: 'Tak' }, { key: 'no', label: 'Nie' }], recommendation: null,
      createdAt: '2026-12-24T13:00:00Z', ageHours: 0, prNumber: null, prId: null, areaIds: [], buildingIds: [], cityIds: [] },
    { id: 'dq-12', kind: 'zgłoszenie', question: 'Czy logi dostępu z bramy mają trafiać do monitoringu?',
      summary: 'Zgłoszenie bez PR-a: agent nie wie, czy włączyć zbieranie logów dostępu (więcej danych osobowych w monitoringu).',
      options: [{ key: 'yes', label: 'Włącz' }, { key: 'no', label: 'Zostaw wyłączone' }], recommendation: 'no',
      createdAt: '2026-12-26T21:15:00Z', ageHours: 0, prNumber: null, prId: null, areaIds: [], buildingIds: [], cityIds: ['c-ops'] },
  ].map((d): OwnerDecision => ({ foreign: false, ...d, ageHours: +hours(d.createdAt).toFixed(1) }));
  const pr = (id: string) => FIXTURE_PRS.find((p) => p.id === id)!;
  const site = (prId: string, status: Site['status'], paths: string[], s: Partial<Site>): Site => {
    const buildingIds = known(paths);
    const areaIds = [...new Set(buildingIds.map((b) => world.buildings.find((x) => x.id === b)!.areaId))];
    return { prId, number: pr(prId).number, title: pr(prId).title, status, ciState: null, ciUrl: null, draft: false, updatedAt: pr(prId).updatedAt,
      areaIds, buildingIds, newFiles: 0, files: paths.length, costUsd: 0, fixups: 0, decisionIds: [], foreign: false, ...s };
  };
  const sites: Site[] = [
    site('pr-42', 'waiting-owner', ['api/app/cart/discounts.py', 'api/app/cart/service.py', 'api/app/cart/router.py', 'web/src/features/cart/DiscountField.tsx',
      'web/src/features/cart/CartPage.tsx', 'web/src/features/cart/cartApi.ts'], { ciState: 'success', newFiles: 2, files: 12, costUsd: 4.86, fixups: 1, decisionIds: ['dq-7'] }),
    site('pr-43', 'ci-failing', ['api/app/orders/reports/daily.py', 'api/app/orders/reports/exports.py', 'api/app/orders/reports/ledger_sync.py',
      'api/app/orders/service.py', 'api/app/orders/router.py'], { ciState: 'failure', ciUrl: 'https://github.com/kramik/kramik/actions/runs/4301/job/43011', files: 5, costUsd: 3.92, fixups: 3, decisionIds: ['dq-9'] }),
    site('pr-41', 'ready', ['web/src/shared/format.ts', 'web/src/layouts/Footer.tsx'], { ciState: 'success', files: 2, costUsd: 0.38 }),
  ];
  const tour = fixtureTour(world, { decisions, sites, areas, days: 30 }, rules, ratings, now);
  const all = Object.values(ratings);
  return {
    generatedAt: now.toISOString(), days: 30, hasFriday: true, sha: world.project.sha,
    areas, ranking: rankingOf(areas), sites, decisions, tour,
    totals: { costUsd: 61.4, prs: 14, fixups: 21, failedWork: 4, ownerDecisions: 7, autoDecisions: 38, medianDecisionHours: 5.5 },
    tourStats: { rated: all.length, useful: all.filter((r) => r.rating === 'useful').length },
  };
}

const pl = (n: number, one: string, few: string, many: string) => {
  const m10 = n % 10, m100 = n % 100;
  return n === 1 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many;
};

/** At most 3 sentences, strongest part first, with the numbers. */
function reasonsOf(parts: ScoreParts, r: AreaRaw, smells: Smell[]): string[] {
  const say: Record<keyof ScoreParts, () => string> = {
    churn: () => `W 30 dni zmieniono ${r.changedLines} linii, to ${Math.round(r.relChurn * 100)}% kodu osiedla.`,
    complexity: () => [r.overCc ? `${r.overCc} ${pl(r.overCc, 'plik ma', 'pliki mają', 'plików ma')} funkcje ponad limit złożoności (CC > 10)` : '',
      r.bigFiles ? `${r.bigFiles} ${pl(r.bigFiles, 'plik ma', 'pliki mają', 'plików ma')} ponad 400 linii` : ''].filter(Boolean).join(', ') + '.',
    tangle: () => `${r.tangles} ${pl(r.tangles, 'splątanie', 'splątania', 'splątań')} z innymi osiedlami i ${r.flaggedFlows} ${pl(r.flaggedFlows, 'podejrzana zależność', 'podejrzane zależności', 'podejrzanych zależności')}.`,
    findings: () => `Recenzje potwierdziły tu ${r.findingsConfirmed} ${pl(r.findingsConfirmed, 'uwagę', 'uwagi', 'uwag')}${r.findingsOpen ? `, ${r.findingsOpen} nadal otwarte` : ''}.`,
    rework: () => `Agenci poprawiali swoją pracę ${r.fixups} ${pl(r.fixups, 'raz', 'razy', 'razy')}${r.failedWork ? `, ${r.failedWork} ${pl(r.failedWork, 'zadanie się nie udało', 'zadania się nie udały', 'zadań się nie udało')}` : ''}${r.revertedFiles ? `, ${r.revertedFiles} ${pl(r.revertedFiles, 'plik oddany', 'pliki oddane', 'plików oddanych')}` : ''}.`,
    attention: () => `Musiałeś sam rozstrzygnąć ${r.ownerDecisions} ${pl(r.ownerDecisions, 'pytanie', 'pytania', 'pytań')} przy PR-ach tego osiedla.`,
  };
  const out = PART_KEYS.filter((k) => parts[k] > 0).sort((a, b) => parts[b] * WEIGHTS[b] - parts[a] * WEIGHTS[a]).slice(0, 3).map((k) => say[k]());
  if (!out.length) out.push(smells.length ? `${smells.length} ${pl(smells.length, 'zapach kodu', 'zapachy kodu', 'zapachów kodu')}, bez zmian w oknie.` : 'Spokojnie: brak zmian i uwag w oknie.');
  return out;
}

/** The refactor order for one estate, from the contract's fixed template. */
export function fixtureDraft(world: World, ins: Insights, areaId: string): IssueDraft | null {
  const ai = ins.areas.find((a) => a.areaId === areaId);
  const area = world.areas.find((a) => a.id === areaId);
  if (!ai || !area) return null;
  const city = world.cities.find((c) => c.id === area.cityId);
  const smells = world.smells.filter((s) => ai.smellIds.includes(s.id)).sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'bad' ? -1 : 1));
  const flows = world.flows.filter((f) => ai.flowIds.includes(f.id));
  const name = (id: string | null) => world.areas.find((a) => a.id === id)?.path ?? id ?? '?';
  const problems = smells.slice(0, 15).map((s) => `- \`${s.file || name(s.areaIds[0] ?? null)}${s.line ? ':' + s.line : ''}\`${s.function ? ` ${s.function}()` : ''}: ${s.title}${s.value !== null && s.limit !== null ? ` (${s.value} przy limicie ${s.limit})` : ''}`);
  const files = [...new Set(smells.map((s) => s.file).filter(Boolean))];
  const body = [
    `## Cel`, `Uporządkować osiedle \`${area.path}\` tak, żeby zmiany w nim przestały wymagać ciągłych poprawek.`, '',
    `## Dlaczego teraz`, ...ai.reasons.map((r) => `- ${r}`), `- Wynik ${ai.score}/100, poziom: ${LEVEL_LABEL[ai.level]}.`, '',
    `## Problemy (najgorsze najpierw)`, ...(problems.length ? problems : ['- brak zapachów kodu; zob. zależności']),
    ...(smells.length > 15 ? [`- i ${smells.length - 15} więcej`] : []), '',
    ...(flows.length ? [`## Podejrzane zależności`, ...flows.map((f) => `- ${name(f.fromAreaId)} → ${name(f.toAreaId)}: ${f.flags.join(', ')} (${f.imports} ${pl(f.imports, 'import', 'importy', 'importów')})`), ''] : []),
    `## Zakres`, '- bez zmiany zachowania', '- bez zmian poza osiedlem, chyba że wymaga tego usunięcie zależności', '',
    `## Kryteria akceptacji`, '- żadna funkcja w osiedlu nie przekracza CC 10, żaden plik 400 linii',
    ...(flows.some((f) => f.flags.includes('cycle') || f.flags.includes('mutual')) ? ['- cykl między osiedlami usunięty (importy tylko w jedną stronę)'] : []),
    '- testy zielone',
  ].join('\n');
  return { title: `Refaktor osiedla ${area.path} (wynik ${ai.score}/100)`, body,
    type: 'improvement', components: city ? [city.name] : [], areaId, files };
}
