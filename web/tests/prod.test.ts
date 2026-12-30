import { describe, expect, it } from 'vitest';
import {
  acceptPlan, availability, decisionPlan, dropToken, eventHint, finishPlan, frame, normalizeStatus, normalizeTargets, readOn,
  readToken, prDecisions, refactorPlan, saveOn, saveToken, NOT_WAITING, PROD_LABEL, PROD_OFF_TIP, TOKEN_KEY,
  type FridayTargets, type KV, type ProdStatus,
} from '../src/logic/prod';
import { ANSWERED_HIDE_MS, withoutAnswered } from '../src/logic/insights';
import type { Insights } from '../src/types';
import type { OwnerDecision, Turn, TurnEvent } from '../src/types';

const mem = (): KV & { m: Map<string, string> } => { const m = new Map<string, string>(); return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) }; };

const ev = (id: string, source: TurnEvent['source'], extra: Partial<TurnEvent> = {}): TurnEvent => ({
  id, source, kind: 'bug', severity: 'bad', title: 'Uwaga ' + id, detail: '', fix: '', file: 'a.py', line: 1, buildingId: null, cityId: null,
  shapeIds: [], verdict: null, evidence: null, ...extra,
});
const turn = (decisions: Turn['decisions'], events: TurnEvent[]): Turn => ({
  pr: { id: '7', number: 7, title: 'Tagi' }, events, decisions, budget: { crews: 3, avgFixupUsd: 0.5 },
} as unknown as Turn);
const STATUS: ProdStatus = { available: true, reason: null, guiUrl: 'https://f.example/demo/decisions', costs: { fixup: 0.164, implement: 2.07 }, history: [] };
const targets = (over: Partial<FridayTargets> = {}): FridayTargets => normalizeTargets({
  available: true, reason: null, reviewReason: null, costs: { fixup: 0.164 }, guiUrl: 'https://f.example/demo/item/acme/demo/7',
  review: { decisionId: 11, question: 'Które uwagi?', options: [{ key: 'fix', label: 'Zastosuj zaznaczone uwagi (fixer)' }, { key: 'ignore', label: 'Zostaw - zajmę się sam' }],
    headSha: 'aaa', reviewId: 5, matches: true, reason: null, guiUrl: 'https://f.example/demo/decisions' },
  codeMap: { id: 3, state: 'done', headSha: 'aaa', current: true, open: true, approved: false, drafts: 0, guiUrl: 'https://f.example/demo/code-maps/3' },
  ...over,
}, '7');
const cm = (id: string, finding: string, sent: string | null = null) => ev(id, 'codemap', { codeMap: { id: 3, finding, headSha: 'aaa', sent, draft: null } });

describe('prod mode: the switch', () => {
  it('is disabled with the configuration tooltip without a server status or when unavailable', () => {
    expect(availability(null)).toEqual({ enabled: false, tip: PROD_OFF_TIP });
    expect(availability(normalizeStatus({ available: false, reason: null }))).toEqual({ enabled: false, tip: PROD_OFF_TIP });
    expect(availability(normalizeStatus({ available: false, reason: 'Ten projekt nie ma friday_repo' })).tip).toBe('Ten projekt nie ma friday_repo');
    expect(availability(STATUS).enabled).toBe(true);
  });
  it('keeps the token in local storage and the on state per tab', () => {
    const s = mem();
    expect(readToken(s)).toBeNull();
    saveToken(s, '  abc \n');
    expect(s.m.get(TOKEN_KEY)).toBe('abc');
    expect(readToken(s)).toBe('abc');
    saveToken(s, '   ');
    expect(readToken(s)).toBe('abc');
    dropToken(s);
    expect(readToken(s)).toBeNull();
    expect(readToken(null)).toBeNull();
    const t = mem();
    expect(readOn(t)).toBe(false);
    saveOn(t, true);
    expect(readOn(t)).toBe(true);
    saveOn(t, false);
    expect(readOn(t)).toBe(false);
    const broken: KV = { getItem: () => { throw new Error('private'); }, setItem: () => { throw new Error('x'); }, removeItem: () => { throw new Error('x'); } };
    expect(readToken(broken)).toBeNull();
    expect(() => saveToken(broken, 'x')).not.toThrow();
  });
  it('draws the red frame and its label only while on', () => {
    expect(frame(true)).toEqual({ cls: 'prod-on', label: PROD_LABEL });
    expect(PROD_LABEL).toBe('PROD: akcje idą do Friday');
    expect(frame(false)).toEqual({ cls: null, label: null });
  });
});

describe('prod mode: what Friday will do', () => {
  it('"Wyślij decyzje do Friday" answers the open review decision with the chosen findings', () => {
    const t = turn({ 'r5-0': 'fix', 'r5-2': 'fix', 'r5-1': 'defer' }, [ev('r5-0', 'review'), ev('r5-1', 'review'), ev('r5-2', 'review'), ev('cx-1', 'smell')]);
    const p = finishPlan(t, targets({ codeMap: null }));
    expect(p.localReason).toBeNull();
    expect(p.steps).toHaveLength(1);
    expect(p.steps[0]).toMatchObject({ kind: 'review-answer', body: { prId: '7', eventIds: ['r5-0', 'r5-2'] }, link: 'https://f.example/demo/decisions' });
    expect(p.steps[0].title).toContain('„Zastosuj zaznaczone uwagi (fixer)”, 2 uwagi');
    expect(p.steps[0].effect).toContain('commit na gałąź PR-a #7');
    expect(p.steps[0].cost).toContain('$0.16');
  });
  it('without a fix the answer is "Zostaw", at no model cost', () => {
    const t = turn({ 'r5-0': 'accept' }, [ev('r5-0', 'review')]);
    const s = finishPlan(t, targets({ codeMap: null })).steps[0];
    expect(s.body).toEqual({ prId: '7', eventIds: [] });
    expect(s.title).toContain('„Zostaw - zajmę się sam”');
    expect(s.cost).toBe('Bez kosztu modelu.');
  });
  it('stays local with a reason when Friday does not wait for a decision', () => {
    const t = turn({ 'r5-0': 'fix' }, [ev('r5-0', 'review')]);
    const p = finishPlan(t, targets({ review: null, reviewReason: NOT_WAITING, codeMap: null }));
    expect(p.steps).toEqual([]);
    expect(p.localReason).toBe('Friday nie czeka teraz na decyzje o uwagach z recenzji tego PR.');
    expect(finishPlan(t, null).localReason).toBe(PROD_OFF_TIP);
  });
  it('code map findings become reactions (Odłóż = issue, Przyjmij = ignore), never twice', () => {
    const t = turn({ 'cm3-f1': 'defer', 'cm3-f2': 'accept', 'cm3-f3': 'fix' }, [cm('cm3-f1', 'f1'), cm('cm3-f2', 'f2'), cm('cm3-f3', 'f3', 'fix')]);
    const p = finishPlan(t, targets({ review: null }));
    expect(p.steps.map((s) => s.body)).toEqual([{ codeMapId: 3, finding: 'f1', action: 'issue' }, { codeMapId: 3, finding: 'f2', action: 'ignore' }]);
    expect(p.steps[0].effect).toContain('przy „Zatwierdź mapę kodu w Friday”');
    const stale = finishPlan(t, targets({ review: null, codeMap: { ...targets().codeMap!, current: false } }));
    expect(stale.steps).toEqual([]);
    expect(stale.localReason).toContain('starszego commita');
  });
  it('"Zatwierdź mapę kodu w Friday" approves the code map, or sends its review when drafts wait', () => {
    const t = turn({}, []);
    const a = acceptPlan(t, targets());
    expect(a.steps[0]).toMatchObject({ kind: 'codemap-approve', body: { prId: '7' }, link: 'https://f.example/demo/code-maps/3' });
    expect(a.steps[0].effect).toContain('zwolni bramkę „Mapa kodu”');
    const d = acceptPlan(t, targets({ codeMap: { ...targets().codeMap!, drafts: 2 } }));
    expect(d.steps[0].title).toContain('2 reakcje');
    expect(d.steps[0].effect).toContain('issue na GitHubie');
    expect(d.steps[0].cost).toContain('$0.16');
    expect(acceptPlan(t, targets({ codeMap: null })).localReason).toContain('nie ma mapy kodu');
    expect(acceptPlan(t, targets({ codeMap: { ...targets().codeMap!, approved: true } })).steps).toEqual([]);
  });
  it('"Czeka na Ciebie" answers with the option, with the cost of the work it orders', () => {
    const d = { id: '12', kind: 'implement', question: 'Zrobić?', options: [{ key: 'yes', label: 'Tak' }, { key: 'no', label: 'Nie' }], prNumber: null } as unknown as OwnerDecision;
    const yes = decisionPlan(d, 'yes', STATUS).steps[0];
    expect(yes).toMatchObject({ kind: 'decision-answer', body: { decisionId: '12', option: 'yes' }, link: STATUS.guiUrl });
    expect(yes.title).toBe('Decyzja #12: „Tak”');
    expect(yes.cost).toContain('$2.07');
    expect(decisionPlan(d, 'no', STATUS).steps[0].cost).toContain('Bez kosztu modelu');
    expect(decisionPlan(d, 'maybe', STATUS).steps).toEqual([]);
    expect(decisionPlan(d, 'yes', null).localReason).toBe(PROD_OFF_TIP);
  });
  it('"Zleć refaktor" files the order as a new item (an issue on GitHub)', () => {
    const p = refactorPlan('a1', 'koszyk', { title: 'Refaktor: koszyk', body: 'x', type: 'improvement', components: ['api'], areaId: 'a1', files: [] }, STATUS);
    expect(p.steps[0]).toMatchObject({ kind: 'new-item', body: { areaId: 'a1' }, title: 'Nowe zgłoszenie: Refaktor: koszyk', link: 'https://f.example/demo/items' });
    expect(p.steps[0].effect).toContain('issue na GitHubie');
    expect(p.steps[0].effect).toContain('komponenty: api');
  });
  it('tells under a finding whether its choice reaches Friday', () => {
    expect(eventHint(ev('r5-0', 'review'), targets())).toContain('„Wyślij decyzje do Friday”');
    expect(eventHint(ev('s1', 'smell'), targets())).toContain('tylko w Code City');
    expect(eventHint(cm('cm3-f1', 'f1', 'ignore'), targets())).toContain('„ignoruj”');
    expect(eventHint(cm('cm3-f1', 'f1'), targets())).toContain('Popraw = popraw');
    expect(eventHint(ev('r5-0', 'review'), null)).toContain('tylko w Code City');
  });
});

describe('withoutAnswered', () => {
  const data = { decisions: [{ id: '1' }, { id: '2' }] } as unknown as Insights;
  it('hides a question answered a moment ago, and only for a while', () => {
    expect(withoutAnswered(data, new Map([['1', 1000]]), 2000)!.decisions.map((d) => d.id)).toEqual(['2']);
    expect(withoutAnswered(data, new Map([['1', 1000]]), 1000 + ANSWERED_HIDE_MS)).toBe(data);
    expect(withoutAnswered(data, new Map(), 0)).toBe(data);
    expect(withoutAnswered(null, new Map(), 0)).toBeNull();
  });
});

describe('decisions about the PR itself', () => {
  const dec = (id: string, kind: string, prId: string | null): OwnerDecision => ({ id, kind, prId, prNumber: prId ? Number(prId) : null, question: `Zmergować PR #${prId}?`, summary: '',
    options: [{ key: 'merge', label: 'Merge' }, { key: 'hold', label: 'Nie teraz' }], recommendation: null, createdAt: '', ageHours: 1, areaIds: [], buildingIds: [], cityIds: [], foreign: false });
  it('are those of this PR, without the review of its findings', () => {
    const all = [dec('1', 'merge', '7'), dec('2', 'review', '7'), dec('3', 'merge', '8'), dec('4', 'scope', null)];
    expect(prDecisions(all, '7').map((d) => d.id)).toEqual(['1']);
  });
  it('are answered with their own option; "Nie teraz" orders nothing', () => {
    const p = decisionPlan(dec('859', 'merge', '7'), 'merge', STATUS);
    expect(p.steps[0].body).toEqual({ decisionId: '859', option: 'merge' });
    expect(decisionPlan(dec('859', 'merge', '7'), 'hold', STATUS).steps[0].cost).toContain('Bez kosztu modelu');
  });
});
