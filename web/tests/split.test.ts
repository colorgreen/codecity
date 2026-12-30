import { describe, expect, it } from 'vitest';
import {
  approveOptions, buttons, emptyDraft, estateAreaColors, estateNotes, estateOfDir, estateOfPath, existingPlan, newEstates, hasInstruction, missingNotes, normalizeSplitList,
  normalizeSplitPlan, planRows, setRowNote, splitAction, toggleRow, versionTabs, warningLines, type SplitList, type SplitPlan,
} from '../src/logic/split';
import { FixtureSource } from '../src/data/fixtureSource';

const raw = {
  id: 12, kind: 'package', path: 'backend/app', state: 'done', sha: 'a'.repeat(40), atHead: true, verdict: 'change', summary: 'Dwa osiedla.',
  revision: 2, revisions: [11, 12], newest: true, request: { note: 'mniej', estateNotes: [{ estate: 'web', verdict: 'change', note: 'z api' }, { estate: 'x', verdict: 'nope' }] },
  issues: { web: { id: 31, state: 'open', number: 44, title: 'Refaktor app', url: 'https://github.com/o/r/issues/44' } },
  data: {
    verdict: 'change', summary: 'Dwa osiedla.', reasons: ['a', 'b', 'c', 'd'],
    estates: [
      { id: 'logic', name: 'Logika', dir: 'backend/app/logic', responsibility: 'Reguły.', files: ['backend/app/rules.py'], fileCount: 1, nloc: 100, importsToRewrite: 3, dependsOn: [] },
      { id: 'web', name: 'Web', dir: 'backend/app/web', responsibility: 'HTTP.', files: ['backend/app/api.py', 'backend/app/views.py'], fileCount: 2, nloc: 400, importsToRewrite: 9, dependsOn: ['logic'] },
    ],
    core: { files: ['backend/app/db.py'], reason: 'wspólne', fileCount: 1, nloc: 50 },
    steps: [{ step: 1, estate: 'web', risk: 'low', why: 'mało importów', after: null }, { step: 2, estate: 'logic', risk: 'high', why: 'cykl', after: 'web' }],
    moves: [{ from: 'backend/app/api.py', to: 'backend/app/web/api.py', estate: 'web' }, { from: 'backend/app/views.py', to: 'backend/app/web/views.py', estate: 'web' },
      { from: 'backend/app/rules.py', to: 'backend/app/logic/rules.py', estate: 'logic' }],
    cycles: [['web', 'logic']], warnings: ['Cykl zależności: web ↔ logic', 'Krok 2 dotyka 9 importów.'], unassigned: [], facts: { path: 'backend/app', files: 4, nloc: 550, module: 'app' },
  },
};
const list = (over: Partial<SplitList> = {}): SplitList => ({ enabled: true, reason: null, ordersEnabled: true, ordersReason: null, avgUsd: 0.4, items: [], ...over });
const fresh = (over: Partial<SplitPlan> = {}): SplitPlan => ({ ...normalizeSplitPlan(raw), issues: {}, ...over });

describe('normalising a package plan', () => {
  it('reads ids as strings, versions, the request and the issues', () => {
    const p = normalizeSplitPlan(raw);
    expect(p.id).toBe('12');
    expect(p.revisions).toEqual(['11', '12']);
    expect(p.request.estateNotes).toEqual([{ estate: 'web', verdict: 'change', note: 'z api' }]);
    expect(p.issues.web.number).toBe(44);
    expect(p.data!.estates[1].dependsOn).toEqual(['logic']);
  });
  it('a plan without versions is its own only version', () => {
    expect(normalizeSplitPlan({ id: 'x-demo', state: 'done' }).revisions).toEqual(['x-demo']);
  });
  it('the list keeps only package plans', () => {
    const l = normalizeSplitList({ enabled: true, ordersEnabled: false, ordersReason: 'off', items: [{ id: 1, kind: 'module', state: 'done' }, { id: 'x-a', kind: 'package', state: 'done', example: true }] });
    expect(l.items.map((i) => i.id)).toEqual(['x-a']);
    expect(l.items[0].example).toBe(true);
    expect(l.ordersReason).toBe('off');
  });
});

describe('the table', () => {
  it('rows follow the steps, each with its colour and issue', () => {
    const rows = planRows(normalizeSplitPlan(raw));
    expect(rows.map((r) => r.estate.id)).toEqual(['web', 'logic']);
    expect(rows[0].issue?.number).toBe(44);
    expect(rows[0].color).not.toBe(rows[1].color);
  });
  it('maps paths before and after to the estates', () => {
    const p = normalizeSplitPlan(raw);
    expect(estateOfPath(p, 'before').get('backend/app/api.py')).toBe('web');
    expect(estateOfPath(p, 'after').get('backend/app/logic/rules.py')).toBe('logic');
    expect(estateOfDir(p, 'backend/app/web/__init__.py')).toBe('web');
    expect(estateOfDir(p, 'backend/app/db.py')).toBeNull();
  });
  it('"Po": the new estates by their directory, a hovered row alone, each plate in the colour of its row', () => {
    const p = normalizeSplitPlan(raw);
    const areas = [{ id: 'a-app', path: 'backend/app' }, { id: 'a-web', path: 'backend/app/web' }, { id: 'a-logic', path: 'backend/app/logic' }, { id: 'a-webx', path: 'backend/app/web/x' }];
    expect(newEstates(p, areas, null).map((a) => a.id)).toEqual(['a-web', 'a-logic']);
    expect(newEstates(p, areas, 'logic').map((a) => a.id)).toEqual(['a-logic']);
    const color = new Map(planRows(p).map((r) => [r.estate.id, r.color]));
    const got = estateAreaColors(p, newEstates(p, areas, null), color);
    expect([...got.keys()]).toEqual(['a-web', 'a-logic']);
    expect(got.get('a-web')).toBe(color.get('web'));
    expect(got.get('a-logic')).toBe(color.get('logic'));
    expect(estateAreaColors(p, [{ id: 'a-app', path: 'backend/app' }], color).size).toBe(0);
  });
  it('warnings: a cycle in words once, the rest as they are', () => {
    expect(warningLines(normalizeSplitPlan(raw).data!)).toEqual(['Cykl: Web ↔ Logika importują się nawzajem', 'Krok 2 dotyka 9 importów.']);
  });
});

describe('the decisions of a row', () => {
  it('become estateNotes; a second click takes the decision back, the note stays', () => {
    let d = toggleRow(emptyDraft(), 'web', 'change');
    d = setRowNote(d, 'web', '  przenieś też db.py ');
    d = toggleRow(d, 'logic', 'drop');
    d = toggleRow(d, 'ghost', 'keep');
    const estates = normalizeSplitPlan(raw).data!.estates;
    expect(estateNotes(d, estates)).toEqual([{ estate: 'web', verdict: 'change', note: 'przenieś też db.py' }, { estate: 'logic', verdict: 'drop' }]);
    d = toggleRow(d, 'web', 'change');
    expect(d.rows.web).toBeUndefined();
    d = toggleRow(d, 'web', 'keep');
    expect(d.rows.web).toEqual({ verdict: 'keep', note: '' });
  });
  it('a note longer than Friday takes is cut', () => {
    expect(setRowNote(emptyDraft(), 'web', 'x'.repeat(1500)).rows.web.note).toHaveLength(1000);
  });
  it('instructions and missing notes', () => {
    expect(hasInstruction(emptyDraft())).toBe(false);
    expect(hasInstruction({ rows: {}, note: ' uwaga ' })).toBe(true);
    expect(missingNotes(toggleRow(emptyDraft(), 'web', 'change'))).toEqual(['web']);
  });
});

describe('the buttons', () => {
  it('a fresh plan: nothing to revise yet, approve orders every estate in step order', () => {
    const b = buttons(fresh(), emptyDraft(), list(), false);
    expect(b.revise.enabled).toBe(false);
    expect(b.approve.enabled).toBe(true);
    expect(b.options).toEqual(['web', 'logic']);
  });
  it('any instruction enables "Popraw propozycję"; a change asks for a new version first', () => {
    const d = setRowNote(toggleRow(emptyDraft(), 'web', 'change'), 'web', 'z api');
    const b = buttons(fresh(), d, list(), false);
    expect(b.revise.enabled).toBe(true);
    expect(b.approve.enabled).toBe(false);
    expect(buttons(fresh(), toggleRow(emptyDraft(), 'web', 'change'), list(), false).revise.reason).toMatch(/napisz/);
  });
  it('removed rows and ordered estates are not ordered again', () => {
    const d = toggleRow(emptyDraft(), 'logic', 'drop');
    expect(approveOptions(fresh(), d)).toEqual(['web']);
    expect(buttons(fresh(), d, list(), false).approve.enabled).toBe(true);
    const all = fresh({ issues: { web: { id: 1, state: 'queued', number: null, title: '', url: null }, logic: { id: 2, state: 'queued', number: null, title: '', url: null } } });
    expect(buttons(all, emptyDraft(), list(), false).approve.reason).toMatch(/już zlecone/);
  });
  it('older versions, examples, switches off, a plan that keeps', () => {
    expect(buttons(fresh({ newest: false }), emptyDraft(), list(), false).approve.reason).toMatch(/starsza wersja/i);
    expect(buttons(fresh({ example: true }), { rows: {}, note: 'x' }, list(), false).revise.reason).toMatch(/przykład/);
    expect(buttons(fresh(), emptyDraft(), list({ ordersEnabled: false, ordersReason: 'Zlecenia wyłączone.' }), false).approve.reason).toBe('Zlecenia wyłączone.');
    expect(buttons(fresh(), { rows: {}, note: 'x' }, list({ enabled: false, reason: 'Oceny wyłączone.' }), false).revise.reason).toBe('Oceny wyłączone.');
    const keep = fresh();
    keep.data = { ...keep.data!, verdict: 'keep' };
    expect(buttons(keep, emptyDraft(), list(), false).approve.enabled).toBe(false);
  });
});

describe('versions and the action', () => {
  it('"Wersja 1 · 2" only with several versions', () => {
    expect(versionTabs(fresh())).toEqual([{ id: '11', n: 1, current: false, newest: false }, { id: '12', n: 2, current: true, newest: true }]);
    expect(versionTabs(fresh({ revisions: ['12'] }))).toEqual([]);
  });
  it('"Podziel osiedle": threshold, reason, the plan being made, an existing plan, an example', () => {
    expect(splitAction(3, list(), false, false).shown).toBe(false);
    const small = splitAction(5, list(), false, false);
    expect(small.shown && !small.enabled).toBe(true);
    expect(small.tip).toMatch(/od 8 plików/);
    expect(splitAction(9, list({ enabled: false, reason: 'Wyłączone.' }), false, false).tip).toBe('Wyłączone.');
    expect(splitAction(9, list(), false, false).enabled).toBe(true);
    const row = { id: '5', path: 'a', state: 'running' as const, error: null, sha: null, atHead: null, verdict: null, summary: null, example: false };
    expect(splitAction(9, list({ items: [row] }), false, false).sub).toBe('AI ocenia…');
    const ex = { ...row, id: 'x-a', state: 'done' as const, example: true, verdict: 'change' as const };
    const a = splitAction(9, list({ enabled: false, items: [ex] }), false, false);
    expect(a.enabled && a.open?.id === 'x-a').toBe(true);
    expect(a.sub).toMatch(/przykład/);
    // a finished plan of an older commit does not open by itself
    expect(existingPlan([{ ...row, state: 'done', atHead: false }])).toBeNull();
  });
});

describe('fixture: the plan of api/app/core', () => {
  it('two versions, a new one from the decisions, the final order and the town after', async () => {
    const src = new FixtureSource({ getItem: () => null, setItem: () => {}, removeItem: () => {} } as unknown as Storage);
    const l = await src.splitList('kramik', 'api/app/core');
    expect(l.items).toHaveLength(1);
    const v2 = await src.splitPlan('kramik', l.items[0].id);
    expect(v2.revision).toBe(2);
    expect(v2.data!.estates.map((e) => e.id)).toEqual(['http', 'ops']);
    const id = await src.splitOrder('kramik', { kind: 'package', path: 'api/app/core', revise: Number(v2.id), note: '', estateNotes: [{ estate: 'ops', verdict: 'drop' }] });
    const v3 = await src.splitPlan('kramik', id);
    expect(v3.revisions).toHaveLength(3);
    expect(v3.data!.estates.map((e) => e.id)).toEqual(['http']);
    expect((await src.splitPlan('kramik', v2.id)).newest).toBe(false);
    const r = await src.splitApprove('kramik', v3.id, { options: ['http'], implement: false, note: '' });
    expect(r.issues).toHaveLength(1);
    expect((await src.splitPlan('kramik', v3.id)).issues.http).toBeTruthy();
    const after = await src.splitWorld('kramik', v3.id);
    expect(after.project.hypothetical).toBe(true);
    expect(after.areas.some((a) => a.path === 'api/app/core/http')).toBe(true);
    expect(after.buildings.some((b) => b.path === 'api/app/core/http/errors.py')).toBe(true);
    await expect(src.splitWorld('kramik', (await src.splitList('kramik', 'api/app/cart')).items[0].id)).rejects.toThrow(/niczego nie przenosi/);
  });
});
