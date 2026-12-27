// What a card says by default: top-N lists, capped reasons, numbers judged against limits and the rest of the project.
import { describe, expect, it } from 'vitest';
import { buildingBrief, capReasons, changeSize, keyFields, LIMIT_CC, LIMIT_NLOC, MAX_REASONS, sevScore, shapeBrief, shareBelow, standsOut, toneWord, topN } from '../src/logic/brief';

type B = Parameters<typeof buildingBrief>[0];
const bld = (o: Partial<B> = {}): B => ({ nloc: 100, maxCc: 3, churn: 0, flags: [], shared: false, usedBy: [], hasTests: true, kind: 'service', ...o } as B);
const churns = (vals: number[]) => vals.map((churn) => ({ churn }));

describe('topN', () => {
  it('keeps order without a score and says how many stay hidden', () => {
    expect(topN(['a', 'b', 'c', 'd', 'e'])).toEqual({ top: ['a', 'b', 'c'], total: 5, hidden: 2 });
  });
  it('sorts by score, highest first, without changing the input', () => {
    const items = [1, 9, 4, 7];
    expect(topN(items, 2, (x) => x).top).toEqual([9, 7]);
    expect(items).toEqual([1, 9, 4, 7]);
  });
  it('handles short and empty lists', () => {
    expect(topN([1], 3)).toEqual({ top: [1], total: 1, hidden: 0 });
    expect(topN([], 3)).toEqual({ top: [], total: 0, hidden: 0 });
    expect(topN([1, 2], -1).top).toEqual([]);
  });
});

describe('reasons and shares', () => {
  it('drops empty reasons and keeps at most three', () => {
    expect(capReasons(['a', null, '', 'b', false, 'c', 'd'])).toEqual(['a', 'b', 'c']);
    expect(MAX_REASONS).toBe(3);
  });
  it('measures the share strictly below a value', () => {
    expect(shareBelow(5, [1, 2, 5, 9])).toBe(0.5);
    expect(shareBelow(5, [])).toBe(0);
  });
  it('says a number stands out only from 80%', () => {
    expect(standsOut(0.79, 'plików')).toBeNull();
    expect(standsOut(0.8, 'plików')).toBe('więcej niż 80% plików');
    expect(standsOut(0.926, 'plików')).toBe('więcej niż 92% plików');
    expect(standsOut(1, 'plików')).toBe('najwięcej ze wszystkich plików');
  });
  it('has a word for each tone (none for plain information)', () => {
    expect(toneWord('bad')).toBe('zły stan');
    expect(toneWord('ok')).toBe('w porządku');
    expect(toneWord('info')).toBe('');
  });
});

describe('buildingBrief', () => {
  it('is fine with nothing over the limits', () => {
    expect(buildingBrief(bld(), churns([0, 1, 2]))).toEqual({ tone: 'ok', reasons: [] });
  });
  it('compares complexity and size with the limits', () => {
    const r = buildingBrief(bld({ maxCc: 14 }), []);
    expect(r.tone).toBe('warn');
    expect(r.reasons).toEqual([`Najbardziej złożona funkcja: 14 (limit ${LIMIT_CC})`]);
    const both = buildingBrief(bld({ maxCc: 14, nloc: 900 }), []);
    expect(both.tone).toBe('bad');
    expect(both.reasons[1]).toBe(`900 linii (limit ${LIMIT_NLOC})`);
  });
  it('mentions churn only when it stands out against the other files', () => {
    const many = churns([1, 1, 2, 2, 3, 3, 4, 4, 5, 30]);
    expect(buildingBrief(bld({ churn: 30 }), many).reasons[0]).toBe('30 commitów w 60 dni: więcej niż 90% plików');
    expect(buildingBrief(bld({ churn: 3 }), many).reasons).toEqual([]);
  });
  it('turns bad with three issues and never says more than three reasons', () => {
    const r = buildingBrief(bld({ maxCc: 20, flags: ['cycle', 'layer'], hasTests: false, shared: true, usedBy: ['a', 'b'] }), []);
    expect(r.tone).toBe('bad');
    expect(r.reasons).toEqual([`Najbardziej złożona funkcja: 20 (limit ${LIMIT_CC})`, 'W cyklu importów', 'Importuje wbrew warstwom']);
  });
  it('adds notes (shared, no tests) after the issues, and "no tests" only when something is wrong', () => {
    expect(buildingBrief(bld({ hasTests: false }), []).reasons).toEqual([]);
    expect(buildingBrief(bld({ shared: true, usedBy: ['a', 'b', 'c'] }), []))
      .toEqual({ tone: 'ok', reasons: ['Używany w 3 osiedlach: zmiana dotyka ich wszystkich'] });
    expect(buildingBrief(bld({ maxCc: 11, hasTests: false }), []).reasons).toEqual([`Najbardziej złożona funkcja: 11 (limit ${LIMIT_CC})`, 'Bez testów']);
  });
});

describe('shapeBrief', () => {
  type S = Parameters<typeof shapeBrief>[0];
  const shape = (o: Partial<S> = {}): S => ({ kind: 'entity', users: ['u1'], writers: [], readers: [], fields: [], ...o } as S);
  const others = [0, 1, 1, 2, 2, 3, 3, 4, 5].map((n) => ({ users: Array.from({ length: n }, (_, i) => 'x' + i) }));
  it('is quiet for an ordinary shape', () => {
    expect(shapeBrief(shape(), others, 1)).toEqual({ tone: 'ok', reasons: [] });
  });
  it('flags a shape used far more than the others and spread over estates', () => {
    const users = Array.from({ length: 12 }, (_, i) => 'f' + i);
    const r = shapeBrief(shape({ users }), others, 4);
    expect(r.reasons).toEqual(['Używa go 12 plików: najwięcej ze wszystkich kształtów', 'Rozlany na 4 osiedla: zmiana pola dotyka ich wszystkich']);
    expect(r.tone).toBe('warn');
  });
  it('flags many writers of an entity and an unused shape', () => {
    expect(shapeBrief(shape({ writers: ['a', 'b', 'c'] }), others, 1).reasons).toEqual(['Zapisuje go 3 plików: łatwo o niespójne zapisy']);
    expect(shapeBrief(shape({ kind: 'schema', writers: ['a', 'b', 'c'] }), others, 1).reasons).toEqual([]);
    expect(shapeBrief(shape({ users: [] }), others, 0)).toEqual({ tone: 'warn', reasons: ['Nikt go nie używa'] });
  });
});

describe('keyFields, changeSize, sevScore', () => {
  it('shows keys first, else the first fields', () => {
    const f = [{ name: 'a' }, { name: 'id', pk: true }, { name: 'b' }, { name: 'userId', fk: 'User' }];
    expect(keyFields(f).map((x) => x.name)).toEqual(['id', 'userId']);
    expect(keyFields([{ name: 'a' }, { name: 'b' }, { name: 'c' }, { name: 'd' }]).map((x) => x.name)).toEqual(['a', 'b', 'c']);
    expect(keyFields([])).toEqual([]);
  });
  it('sizes a change by the lines it touches', () => {
    expect(changeSize({ additions: 10, deletions: 4 })).toBe(14);
    expect(changeSize({ additions: null, deletions: 3 })).toBe(3);
    expect(changeSize({ additions: null, deletions: null })).toBe(0);
  });
  it('ranks the worst findings first', () => {
    const list = [{ severity: 'info' as const }, { severity: 'bad' as const }, { severity: 'warn' as const }];
    expect(topN(list, 3, sevScore).top.map((x) => x.severity)).toEqual(['bad', 'warn', 'info']);
  });
});
