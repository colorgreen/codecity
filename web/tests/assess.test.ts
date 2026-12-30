// Refactor assessments: reusing an answer, tolerant parsing.
import { describe, expect, it } from 'vitest';
import {
  answered, doLabel, fullOf, normalizeAssessList, normalizeAssessment, optionsOf, orderText, type AssessElement,
} from '../src/logic/assess';

const P = 'app/items.py';
const raw = { id: 4, number: null, kind: 'class', path: P, symbol: 'ItemService', line: 3, focus: '', state: 'done', atHead: true, verdict: 'change', summary: 'Dwie role.',
  orders: [{ options: ['o2'], destination: 'issue', draft: false, issue: 9 }],
  data: { reasons: [{ text: 'zapis i mail', line: 3 }], responsibilities: [{ id: 'r1', name: 'Zapis' }], matrix: [{ name: 'save', line: 5, cc: 2, responsibilities: ['r1'], evidence: 'repo' }],
    options: [{ id: 'o1', kind: 'extract_class', title: 'Wydziel mail', why: 'Osobny powód.', steps: ['Dodaj klasę'], recommended: true, migration: true }, { id: 'o2', kind: 'port', title: 'Port' }] } };

describe('actions follow from the assessment', () => {
  const d = normalizeAssessment({ ...raw, data: { ...raw.data, responsibilities: [{ id: 'r1', name: 'Zapis', fit: 'move', reason: 'SQL gdzie indziej', nloc: 40 }, { id: 'r2', name: 'Mail', fit: 'fly' }],
    options: [{ id: 'o1', kind: 'port', responsibility: 'r1' }, { id: 'o2', kind: 'move_domain', responsibility: 'r1', recommended: true }, { id: 'o3', kind: 'state', responsibility: 'zz', lines: [3, 'x'] }],
    cleanups: [{ id: 'c1', kind: 'dead_code', title: 'Usuń old', fix: 'Usuń.', lines: [9] }] } }).data!;
  it('stand under their responsibility, the recommended first; an unknown one belongs to the whole file', () => {
    expect([optionsOf(d, 'r1'), optionsOf(d, 'r2'), optionsOf(d, null)].map((l) => l.map((o) => o.id))).toEqual([['o2', 'o1'], [], ['o3']]);
    expect(d.options[2].lines).toEqual([3]);
    expect(d.responsibilities.map((r) => [r.fit, r.nloc])).toEqual([['move', 40], [null, null]]);
    expect(['move_domain', 'extract_class', 'state'].map(doLabel)).toEqual(['Przenieś', 'Wydziel', 'Zastosuj']);
  });
  it('an assessment without cleanups is an older one', () => {
    expect([d.cleanups?.length, normalizeAssessment(raw).data!.cleanups]).toEqual([1, null]);
  });
  it('the card shows the newest full assessment of the file, not an answer to a narrow question', () => {
    const items = normalizeAssessList({ items: [{ ...raw, id: 9, kind: 'module', focus: 'strategy' }, { ...raw, id: 8 }, { ...raw, id: 7, kind: 'module' }] }).items;
    expect([fullOf(items)?.id, fullOf([])]).toEqual([7, null]);
  });
});

describe('an answer that is already there', () => {
  const e: AssessElement = { kind: 'class', path: P, symbol: 'ItemService', line: 3 };
  const items = (x: object) => normalizeAssessList({ enabled: true, items: [{ ...raw, ...x }] }).items;
  it('is opened again only for the same question, place and commit', () => {
    expect(answered(items({}), e, '', null)?.id).toBe(4);
    expect(answered(items({ state: 'running', atHead: null }), e, '', null)?.id).toBe(4);
    expect(answered(items({ atHead: false }), e, '', null)).toBeNull();
    expect(answered(items({ state: 'failed' }), e, '', null)).toBeNull();
    expect(answered(items({}), e, 'move_domain', null)).toBeNull();
    expect(answered(items({}), e, '', 7)).toBeNull();
  });
});

describe('orders', () => {
  const a = normalizeAssessment(raw);
  it('orders in words', () => {
    expect(orderText(a.orders[0])).toBe('zlecone we Friday');
    expect(orderText({ options: [], destination: 'review', draft: true, work: null, issue: null })).toBe('w recenzji mapy kodu');
  });
});

it('broken answers do not break the window', () => {
  expect(normalizeAssessList(null)).toEqual({ enabled: false, reason: null, avgUsd: null, items: [] });
  expect(normalizeAssessment({ id: 1, state: 'x', data: { options: [{}] } })).toMatchObject({ state: 'failed', kind: 'module', data: { matrix: [], options: [{ steps: [], move: null }] } });
});
