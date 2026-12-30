import { describe, expect, it } from 'vitest';
import { prRows } from '../src/logic/prList';
import type { PrSummary, SiteStatus } from '../src/types';

const pr = (n: number, title: string, author = 'agent'): PrSummary => ({ id: 'pr-' + n, number: n, title, state: 'open', author, updatedAt: '', additions: 1, deletions: 0,
  files: 1, findings: 0, verdict: null, source: 'friday' });
const sites = (m: Record<string, SiteStatus>) => new Map(Object.entries(m).map(([k, status]) => [k, { status }]));

describe('"Pull requesty" in the left column (logic/prList.ts)', () => {
  const prs = [pr(5, 'Nowy ekran faktur'), pr(4, 'Poprawka CI', 'ola'), pr(3, 'Refaktor sesji'), pr(2, 'Stary PR')];
  it('problems first, then work in progress, then the rest, each in the server\'s order', () => {
    const rows = prRows(prs, sites({ 'pr-3': 'ci-failing', 'pr-5': 'in-review', 'pr-4': 'conflict' }));
    expect(rows.map((r) => [r.pr.number, r.group, r.status])).toEqual([[4, 'problem', 'conflict'], [3, 'problem', 'ci-failing'], [5, 'work', 'in-review'], [2, 'other', null]]);
  });
  it("other people's PRs come last, whatever their status", () => {
    const m = new Map<string, { status: SiteStatus; foreign?: boolean }>([['pr-5', { status: 'conflict', foreign: true }], ['pr-4', { status: 'in-review' }]]);
    expect(prRows(prs, m).map((r) => [r.pr.number, r.group])).toEqual([[4, 'work'], [3, 'other'], [2, 'other'], [5, 'foreign']]);
  });
  it('searches by number, title and author, without Polish letters too', () => {
    const s = sites({});
    expect(prRows(prs, s, '#4').map((r) => r.pr.number)).toEqual([4]);
    expect(prRows(prs, s, 'faktur').map((r) => r.pr.number)).toEqual([5]);
    expect(prRows(prs, s, 'ekran FAKTUR').map((r) => r.pr.number)).toEqual([5]);
    expect(prRows(prs, s, 'ola').map((r) => r.pr.number)).toEqual([4]);
    expect(prRows(prs, s, 'zzz')).toEqual([]);
  });
});
