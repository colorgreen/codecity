// Refactor assessments: reusing an answer, what "Zleć wybrane" sends and copies, tolerant parsing.
import { describe, expect, it } from 'vitest';
import {
  answered, assessPlan, normalizeAssessList, normalizeAssessment, orderMarkdown, orderText, QUESTIONS, type AssessElement,
} from '../src/logic/assess';
import type { ProdStatus } from '../src/logic/prod';

const P = 'app/items.py';
const raw = { id: 4, number: null, kind: 'class', path: P, symbol: 'ItemService', line: 3, focus: '', state: 'done', atHead: true, verdict: 'change', summary: 'Dwie role.',
  orders: [{ options: ['o2'], destination: 'issue', draft: false, issue: 9 }],
  data: { reasons: [{ text: 'zapis i mail', line: 3 }], responsibilities: [{ id: 'r1', name: 'Zapis' }], matrix: [{ name: 'save', line: 5, cc: 2, responsibilities: ['r1'], evidence: 'repo' }],
    options: [{ id: 'o1', kind: 'extract_class', title: 'Wydziel mail', why: 'Osobny powód.', steps: ['Dodaj klasę'], recommended: true, migration: true }, { id: 'o2', kind: 'port', title: 'Port' }] } };
const prod: ProdStatus = { available: true, reason: null, guiUrl: 'https://f/x/decisions', costs: { implement: 1.5 }, history: [] };

describe('questions', () => {
  it('an entity can be asked to split', () => expect(QUESTIONS.entity.map((q) => q.focus)).toEqual(['', 'split_entity', 'move_domain']));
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

describe('the chosen options', () => {
  const a = normalizeAssessment(raw);
  it('prod mode: one step with the assessment, the options and the cost of the implementation', () => {
    const p = assessPlan(a, ['o1'], ' bez API ', true, prod);
    expect(p.steps[0]).toMatchObject({ kind: 'assess-order', body: { assessmentId: 4, options: ['o1'], note: 'bez API', implement: true }, link: 'https://f/x/items' });
    expect(p.steps[0].cost).toContain('$1.50');
    expect(assessPlan(a, ['o1'], '', false, null).steps).toEqual([]);
    expect(assessPlan(a, [], '', false, prod).localReason).toContain('co najmniej jedną');
  });
  it('copied as markdown: only the chosen ones', () => {
    const md = orderMarkdown(a, ['o1'], 'bez API');
    expect(md).toContain('- **Wydziel mail**: Osobny powód.');
    expect(md).toContain('Wymaga migracji');
    expect(md).toContain('**Polecenie:** bez API');
    expect(md).not.toContain('Port');
  });
  it('orders in words', () => {
    expect(orderText(a.orders[0])).toBe('zlecone we Friday');
    expect(orderText({ options: [], destination: 'review', draft: true, work: null, issue: null })).toBe('w recenzji mapy kodu');
  });
});

it('broken answers do not break the window', () => {
  expect(normalizeAssessList(null)).toEqual({ enabled: false, reason: null, avgUsd: null, items: [] });
  expect(normalizeAssessment({ id: 1, state: 'x', data: { options: [{}] } })).toMatchObject({ state: 'failed', kind: 'module', data: { matrix: [], options: [{ steps: [], move: null }] } });
});
