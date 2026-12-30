// Work on a building: tolerant parsing of `GET .../work`, the one piece of work a building shows, the card's line and
// where the mark stands and how much it grows far away.
import { describe, expect, it } from 'vitest';
import { lampSize, mapWorkMarks, LAMP_MIN_PX, markGrow, markPlace, MARK_MAX_GROW, MARK_MIN_PX, normalizeWork, workByBuilding, workLine, workMarks, WORK_PHASES, WORK_STYLE, type WorkItem } from '../src/logic/work';

const item = (x: Partial<WorkItem>): WorkItem => ({ number: 980, title: 'Refaktor: _answer', url: 'https://gh/i/980', phase: 'queued', pr: null, implement: true,
  kind: 'finding', orderedAt: '2026-12-29T22:36:32Z', updatedAt: null, files: ['a.py'], buildingIds: ['b1'], ...x });

describe('parsing', () => {
  it('keeps known phases, drops malformed rows and links that are not http', () => {
    const got = normalizeWork({ items: [
      { number: 980, title: 'T', url: 'https://gh/i/980', phase: 'running', pr: null, implement: true, kind: 'finding', files: ['a.py'], buildingIds: ['b1'] },
      { number: 7, phase: 'pr', pr: { number: 974, url: 'https://gh/pull/974' }, buildingIds: ['b2', 3] },
      { number: 8, phase: 'pr', pr: { number: 975, url: 'javascript:alert(1)' }, url: 'javascript:x', buildingIds: ['b3'] },
      { phase: 'merged', buildingIds: ['b4'] }, null, 'x'] });
    expect(got.map((w) => [w.number, w.phase, w.pr?.number ?? null, w.buildingIds])).toEqual([[980, 'running', null, ['b1']], [7, 'pr', 974, ['b2']], [8, 'pr', null, ['b3']]]);
    expect(got[2].url).toBeNull();
    expect(normalizeWork(null)).toEqual([]);
    expect(normalizeWork({ items: 'no' })).toEqual([]);
  });
});

describe('one piece of work per building', () => {
  it('the most pressing phase wins, then the newest order', () => {
    const m = workByBuilding([
      item({ number: 1, phase: 'queued', buildingIds: ['b1', 'b2'] }),
      item({ number: 2, phase: 'running', buildingIds: ['b2'] }),
      item({ number: 3, phase: 'reported', buildingIds: ['b1'], orderedAt: '2027-01-01T00:00:00Z' }),
      item({ number: 4, phase: 'queued', buildingIds: ['b3'], orderedAt: '2026-01-01T00:00:00Z' }),
      item({ number: 5, phase: 'queued', buildingIds: ['b3'], orderedAt: '2026-06-01T00:00:00Z' })]);
    expect([...m].map(([id, w]) => [id, w.number])).toEqual([['b1', 1], ['b2', 2], ['b3', 5]]);
    expect(workMarks(m, (id) => ({ b1: 0, b2: 4 } as Record<string, number>)[id])).toEqual([{ bi: 0, phase: 'queued' }, { bi: 4, phase: 'running' }]);
  });
  it('every phase has its own colour; an issue only is a board, the rest are construction sites', () => {
    expect(new Set(WORK_PHASES.map((p) => WORK_STYLE[p].color)).size).toBe(WORK_PHASES.length);
    expect(WORK_PHASES.filter((p) => WORK_STYLE[p].mark === 'sign')).toEqual(['reported']);
  });
});

describe('on the clean map', () => {
  const m = workByBuilding([item({ phase: 'running', buildingIds: ['a'] }), item({ phase: 'pr', buildingIds: ['b', 'c'] }), item({ phase: 'reported', buildingIds: ['d'] })]);
  const at = (id: string) => 'abcd'.indexOf(id);
  it('no second crane where the PR has its scaffolding; an issue only shows with "Praca agentów"', () => {
    expect(mapWorkMarks(m, at, new Set([0, 1]), { agents: false })).toEqual([{ bi: 0, phase: 'running' }, { bi: 2, phase: 'pr' }]);
    expect(mapWorkMarks(m, at, new Set(), { agents: true }).map((x) => x.bi)).toEqual([0, 1, 2, 3]);
  });
});

describe('the line on the card', () => {
  it('says the state in words and links the issue, or the PR waiting for review', () => {
    expect(workLine(item({ phase: 'running' }))).toEqual({ text: 'Zleciłeś: #980 – Friday poprawia', href: 'https://gh/i/980', title: 'Refaktor: _answer' });
    expect(workLine(item({ phase: 'queued' })).text).toBe('Zleciłeś: #980 – w kolejce, Friday zaraz zacznie');
    expect(workLine(item({ phase: 'queued', number: null, url: null }))).toMatchObject({ text: 'Zleciłeś: zgłoszenie – w kolejce Friday, issue jeszcze niezałożone', href: null });
    expect(workLine(item({ phase: 'pr', pr: { number: 974, url: 'https://gh/pull/974' } }))).toMatchObject({ text: 'Zleciłeś: #980 – PR #974 czeka na odbiór', href: 'https://gh/pull/974' });
    expect(workLine(item({ phase: 'failed' })).text).toBe('Zleciłeś: #980 – nie udało się');
    expect(workLine(item({ phase: 'reported', implement: false })).text).toBe('Zleciłeś: #980 – zgłoszone, czeka (bez poprawki)');
  });
});

describe('the mark in the scene', () => {
  it('a fence around the lot, the crane at the north-east corner, taller than the building', () => {
    const p = markPlace({ x: 10, z: 20, w: 4, d: 3 }, 6);
    expect(p.fence).toEqual({ x: 9.55, z: 19.55, w: 4.9, d: 3.9 });
    expect(p.mast).toEqual({ x: 14.35, z: 19.65 });
    expect(p.height).toBeGreaterThan(6);
    expect(markPlace({ x: 0, z: 0, w: 1, d: 1 }, 0.5).height).toBe(7);
  });
  it('grows far away to keep its height on screen, never shrinks, at most MARK_MAX_GROW', () => {
    expect(markGrow(20, 8)).toBe(1);
    expect(markGrow(MARK_MIN_PX / 8 / 2, 8)).toBeCloseTo(2);
    expect(markGrow(0.01, 8)).toBe(MARK_MAX_GROW);
    expect(markGrow(0, 8)).toBe(1);
  });
  it('the lamp keeps a few pixels on the overview of a whole land', () => {
    expect(lampSize(40, 1)).toBeCloseTo(0.6);
    expect(lampSize(1, 10)).toBeCloseTo(LAMP_MIN_PX);
    expect(lampSize(0.001, 10)).toBe(30);
  });
});
