// Refactor assessments: reusing an answer, tolerant parsing.
import { describe, expect, it } from 'vitest';
import {
  answered, normalizeAssessList, normalizeAssessment, orderText, QUESTIONS, type AssessElement,
} from '../src/logic/assess';

const P = 'app/items.py';
const raw = { id: 4, number: null, kind: 'class', path: P, symbol: 'ItemService', line: 3, focus: '', state: 'done', atHead: true, verdict: 'change', summary: 'Dwie role.',
  orders: [{ options: ['o2'], destination: 'issue', draft: false, issue: 9 }],
  data: { reasons: [{ text: 'zapis i mail', line: 3 }], responsibilities: [{ id: 'r1', name: 'Zapis' }], matrix: [{ name: 'save', line: 5, cc: 2, responsibilities: ['r1'], evidence: 'repo' }],
    options: [{ id: 'o1', kind: 'extract_class', title: 'Wydziel mail', why: 'Osobny powód.', steps: ['Dodaj klasę'], recommended: true, migration: true }, { id: 'o2', kind: 'port', title: 'Port' }] } };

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
