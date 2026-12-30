// "Do poprawy" of a building card: rows from smells and AI proposals, decisions, order, estates, tolerant parsing.
import { describe, expect, it } from 'vitest';
import { byEstate, cleanupOrder, cleanupRow, findingRows, normalizeFindings, optionKey, optionRow, smellKey } from '../src/logic/findings';
import { normalizeAssessment } from '../src/logic/assess';
import { gauges } from '../src/logic/brief';
import { DEP_SHOW_DEFAULT, readDepShow, writeDepShow } from '../src/logic/deps';
import type { Smell } from '../src/types';

const P = 'app/items.py';
const smell = (x: Partial<Smell>): Smell => ({ id: 's1', kind: 'complexity', severity: 'warn', title: 'save: złożoność 14', detail: 'dużo gałęzi', buildingIds: ['b1'], areaIds: [], file: P, line: 5, function: 'save', value: 14, limit: 10, ...x });
const a = normalizeAssessment({ id: 4, kind: 'module', path: P, state: 'done', focus: '', orders: [{ options: ['o2'], destination: 'issue' }],
  data: { options: [{ id: 'o1', kind: 'split_function', title: 'Podziel save', why: 'trzy kroki', steps: ['wydziel'], recommended: true }, { id: 'o2', kind: 'port', title: 'Port', recommended: true },
    { id: 'o3', kind: 'strategy', title: 'Strategia', recommended: false }] } });
const none = { canOrder: true, reason: null, ignored: [], issues: [] };

describe('rows of the table', () => {
  it('worst undecided first, then what was ordered; an option that is not recommended is no finding', () => {
    const rows = findingRows(P, [smell({}), smell({ id: 's2', function: 'load', severity: 'bad', value: 30 })], [a], none);
    expect(rows.map((r) => [r.name, r.state])).toEqual([['load', 'open'], ['save', 'open'], ['Podziel save', 'open'], ['Port', 'ordered']]);
    expect(rows[2].order).toEqual({ assessmentId: 4, options: ['o1'] });
  });
  it('ignored ones go last, an open issue of a smell marks it as ordered, a closed one does not', () => {
    const s = smell({}), t = smell({ id: 's2', function: 'load', title: 'load: złożoność 30' });
    const issue = (state: 'open' | 'closed') => ({ number: 7, title: 'Refaktor: load: złożoność 30 (items.py)', state, url: null, implement: false });
    const rows = findingRows(P, [s, t], [a], { ...none, ignored: [smellKey(s), optionKey(P, 'split_function', 'Podziel save')], issues: [issue('open')] });
    expect(rows.map((r) => [r.name, r.state, r.note])).toEqual([['load', 'ordered', '#7'], ['Port', 'ordered', 'zlecone we Friday'], ['save', 'ignored', null], ['Podziel save', 'ignored', null]]);
    expect(findingRows(P, [t], [], { ...none, issues: [issue('closed')] })[0].state).toBe('open');
  });
  it('the same proposal of two assessments is told once', () => expect(findingRows(P, [], [a, { ...a, id: 5 }], none)).toHaveLength(2));
});

it('in the window every proposal can be decided, also one that is not recommended; ignoring holds across assessments', () => {
  const [, , o3] = a.data!.options, none2 = new Set<string>();
  expect(optionRow(P, a, o3, none2)).toMatchObject({ state: 'open', order: { assessmentId: 4, options: ['o3'] } });
  expect(optionRow(P, { ...a, id: 9 }, o3, new Set([optionKey(P, 'strategy', 'Strategia')])).state).toBe('ignored');
});

it('cleanups are ignored one by one and ordered together', () => {
  const c = { id: 'c1', kind: 'dead_code', title: 'Usuń old', fix: 'Usuń.', lines: [9] };
  expect(cleanupRow(P, a, c, new Set([optionKey(P, 'dead_code', 'Usuń old')])).state).toBe('ignored');
  expect(cleanupRow(P, { ...a, orders: [{ options: ['c1'], destination: 'issue', draft: false, work: null, issue: 3 }] }, c, new Set())).toMatchObject({ state: 'ordered', note: 'zlecone we Friday' });
  expect(cleanupOrder(a, ['c1', 'c2']).order).toEqual({ assessmentId: 4, options: ['c1', 'c2'] });
});

it('files per estate, the biggest group first', () => {
  const area: Record<string, string> = { x: 'A', y: 'B', z: 'B' };
  expect(byEstate(['x', 'y', 'z', 'q'], (b) => area[b])).toEqual([{ areaId: 'B', files: ['y', 'z'] }, { areaId: '', files: ['q'] }, { areaId: 'A', files: ['x'] }]);
});

it('an older or broken answer becomes an empty list; only http links pass', () => {
  expect(normalizeFindings(null)).toEqual({ canOrder: false, reason: null, ignored: [], issues: [] });
  expect(normalizeFindings({ issues: [{ number: 3, title: 't', state: 'open', url: 'javascript:alert(1)' }] }).issues[0].url).toBeNull();
});

it('gauges: against the limit, tests counted from the annexes', () => {
  const g = gauges({ nloc: 900, maxCc: 12, churn: 0, hasTests: null, annexes: [{ kind: 'tests', path: 't', nloc: 1, count: 7, x: 0, z: 0, w: 1, d: 1 }] }, [{ churn: 0 }]);
  expect(g.map((x) => [x.value, x.tone])).toEqual([['12', 'warn'], ['900', 'bad'], ['0', 'ok'], ['7', 'ok']]);
});

it('the dependency switches are remembered', () => {
  let kept: string | null = null;
  writeDepShow({ setItem: (_k, v) => { kept = v; } }, { ...DEP_SHOW_DEFAULT, in: false });
  expect(readDepShow({ getItem: () => kept })).toEqual({ ...DEP_SHOW_DEFAULT, in: false });
  expect(readDepShow({ getItem: () => '{broken' })).toEqual(DEP_SHOW_DEFAULT);
});
