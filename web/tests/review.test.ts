import { describe, expect, it } from 'vitest';
import { FixtureSource, type KV } from '../src/data/fixtureSource';
import type { ProdPlan } from '../src/logic/prod';
import type { Turn } from '../src/types';
import { DECISION_LABEL, fixLimitReached, fixLimitText, outcomeLine, primaryAction, prodNote, reopenDecisions, saveDecisions, stageOf, statusFacts, undecided, type ReviewApi } from '../src/logic/review';
import { needsDecision } from '../src/logic/turnRules';

const mem = (): KV => { const m = new Map<string, string>(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) }; };
const api = (src: FixtureSource, pr = 'pr-42'): ReviewApi => ({
  decide: (id, a) => src.decide('kramik', pr, id, a), phase: (p) => src.phase('kramik', pr, p), reset: () => src.reset('kramik', pr),
});
const plan = (title: string | null, localReason: string | null = null): ProdPlan => ({
  title: title ?? '', localReason, steps: title ? [{ kind: 'review-answer', body: {}, title, effect: '', cost: null, link: null } as never] : [],
});
const off = { prodOn: false, finish: null, accept: null, busy: false };

/** A turn with every finding that needs a decision decided as `a`. */
async function decideAll(src: FixtureSource, a: 'defer' | 'accept'): Promise<Turn> {
  let t = await src.turn('kramik', 'pr-42');
  for (const id of needsDecision(t)) t = await src.decide('kramik', 'pr-42', id, a);
  return t;
}

describe('the review of a PR (logic/review.ts)', () => {
  it('speaks plain words: no turns, crews or phases', () => {
    expect(Object.values(DECISION_LABEL)).toEqual(['Popraw', 'Odłóż', 'Przyjmij']);
    expect(fixLimitText(3)).toBe('Najwyżej 3 uwagi do poprawy w jednym przeglądzie (jedna runda poprawek agenta).');
    expect(stageOf('build')).toBe('open');
    expect(stageOf('inspect')).toBe('open');
    expect(stageOf('result')).toBe('saved');
    expect(stageOf('accepted')).toBe('closed');
  });

  it('the primary button waits with its reason until every finding has a decision', async () => {
    const src = new FixtureSource(mem());
    let t = await src.turn('kramik', 'pr-42');
    const n = undecided(t);
    expect(n).toBeGreaterThan(1);
    let p = primaryAction(t, off)!;
    expect(p).toMatchObject({ action: 'save', label: 'Zapisz decyzje', enabled: false, friday: false });
    expect(p.why).toBe(`Zdecyduj jeszcze o ${n} uwagach.`);
    t = await decideAll(src, 'defer');
    p = primaryAction(t, off)!;
    expect(p).toMatchObject({ enabled: true, why: null });
    expect(primaryAction(t, { ...off, busy: true })).toMatchObject({ enabled: false, why: 'Trwa zapisywanie…' });
  });

  it('code smells of the changed files never wait for a decision and never block the button', async () => {
    const smell = { id: 'sm-1', source: 'smell', verdict: null };
    const t = { events: [smell, { id: 'sm-2', source: 'smell', verdict: null }], decisions: {}, phase: 'inspect' } as unknown as Turn;
    expect(needsDecision(t)).toEqual([]);
    expect(undecided(t)).toBe(0);
    // nothing to decide: the calm reason, not "Zdecyduj jeszcze o 2 uwagach"
    expect(primaryAction(t, off)).toMatchObject({ enabled: false, why: 'Nie ma uwag do decyzji: nic do zapisania.' });
    // a decision taken on a smell (with "Jakość kodu") is saved like any other
    expect(primaryAction({ ...t, decisions: { 'sm-1': 'defer' } } as Turn, off)).toMatchObject({ enabled: true, why: null });
    // in prod mode the answer to Friday goes out whatever the smells
    expect(primaryAction(t, { prodOn: true, finish: plan('Odpowiedz na recenzję'), accept: null, busy: false })).toMatchObject({ enabled: true, friday: true });
    // a review finding still waits
    const mixed = { ...t, events: [...t.events, { id: 'r1-0', source: 'review', verdict: null }] } as unknown as Turn;
    expect(primaryAction(mixed, off)).toMatchObject({ enabled: false, why: 'Zdecyduj jeszcze o 1 uwadze.' });
    // the fixture's smell event needs no decision there either
    const src = new FixtureSource(mem());
    const ft = await src.turn('kramik', 'pr-42');
    expect(ft.events.some((e) => e.source === 'smell')).toBe(true);
    expect(needsDecision(ft).some((id) => ft.events.find((e) => e.id === id)!.source === 'smell')).toBe(false);
    expect((await saveDecisions(api(src), await decideAll(src, 'defer'))).phase).toBe('result');
  });

  it('in prod mode the button says it goes to Friday, and after saving offers the code map\'s approval', () => {
    const t = { events: [], decisions: {}, phase: 'inspect' } as unknown as Turn;
    expect(primaryAction(t, { prodOn: true, finish: plan('Odpowiedz na recenzję'), accept: null, busy: false }))
      .toMatchObject({ label: 'Wyślij decyzje do Friday', enabled: true, friday: true });
    // nothing for Friday and no findings: nothing to save
    expect(primaryAction(t, { prodOn: true, finish: plan(null, 'x'), accept: null, busy: false }))
      .toMatchObject({ label: 'Zapisz decyzje', enabled: false, why: 'Nie ma uwag do decyzji: nic do zapisania.' });
    const saved = { ...t, phase: 'result' } as Turn;
    expect(primaryAction(saved, off)).toBeNull();
    expect(primaryAction(saved, { prodOn: true, finish: null, accept: plan('Zatwierdź mapę kodu'), busy: false })).toMatchObject({ action: 'approve', label: 'Zatwierdź mapę kodu w Friday' });
    expect(primaryAction(saved, { prodOn: true, finish: null, accept: plan('Wyślij recenzję mapy kodu'), busy: false })).toMatchObject({ label: 'Wyślij recenzję mapy kodu do Friday' });
    expect(primaryAction({ ...t, phase: 'accepted' } as Turn, off)).toBeNull();
  });

  it('after sending the same view says the outcome in one line', () => {
    const t = { decisions: { a: 'fix', b: 'defer', c: 'accept', d: 'accept' }, phase: 'inspect' } as unknown as Turn;
    expect(outcomeLine(t, null)).toBeNull();
    expect(outcomeLine({ ...t, phase: 'result' }, 'local')).toBe('Decyzje zapisane tylko w Code City: 1 do poprawy, 1 odłożona, 2 przyjęte.');
    expect(outcomeLine({ ...t, phase: 'result' }, 'friday')).toContain('Decyzje wysłane do Friday');
    expect(outcomeLine({ ...t, phase: 'accepted' }, 'friday', 'friday')).toContain('Mapa kodu zatwierdzona w Friday.');
    expect(prodNote(false, 'open', null, null)).toContain('tylko w Code City');
  });

  it('"Popraw" is limited by the configured rounds of fixes', async () => {
    const src = new FixtureSource(mem());
    let t = await src.turn('kramik', 'pr-42');
    const open = needsDecision(t);
    for (const id of open.slice(0, t.budget.crews)) t = await src.decide('kramik', 'pr-42', id, 'fix');
    expect(fixLimitReached(t, open[t.budget.crews])).toBe(true);
    // a finding already marked "Popraw" keeps it
    expect(fixLimitReached(t, open[0])).toBe(false);
  });

  it('the client drives the server\'s phases: save goes to result, "Zmień decyzje" reopens them as they were', async () => {
    const src = new FixtureSource(mem());
    const t = await decideAll(src, 'accept');
    expect(t.phase).toBe('build');
    const saved = await saveDecisions(api(src), t);
    expect(saved.phase).toBe('result');
    // saving again changes nothing
    expect((await saveDecisions(api(src), saved)).phase).toBe('result');
    const back = await reopenDecisions(api(src), saved);
    expect(stageOf(back.phase)).toBe('open');
    expect(back.decisions).toEqual(saved.decisions);
  });

  it('the server still refuses saving with an undecided finding', async () => {
    const src = new FixtureSource(mem());
    const t = await src.turn('kramik', 'pr-42');
    await expect(saveDecisions(api(src), t)).rejects.toMatchObject({ code: 'undecided' });
  });

  it('the status line: CI, the review\'s verdict and merging as far as the data says', () => {
    const pr = { verdict: null, source: 'friday' };
    expect(statusFacts(pr, null, null)).toEqual([]);
    expect(statusFacts(pr, { verdict: 'take-fix' }, { status: 'ci-failing', ciState: 'failure', draft: false }).map((f) => [f.text, f.tone]))
      .toEqual([['CI nie przechodzi', 'bad'], ['Recenzja: do przyjęcia po poprawce', 'warn']]);
    expect(statusFacts(pr, null, { status: 'conflict', ciState: 'success', draft: true }).map((f) => f.text))
      .toEqual(['CI zielone', 'Konflikt z gałęzią bazową', 'Szkic']);
    expect(statusFacts({ verdict: null, source: 'scenario' }, null, null)[0].text).toBe('PR hipotetyczny (scenariusz)');
  });
});
