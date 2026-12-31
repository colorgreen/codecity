// How far a pull request reaches, and its web of dependencies.
import { describe, expect, it } from 'vitest';
import { prScope, scopeText } from '../src/logic/prScope';
import { streetDir } from '../src/logic/deps';

const areas: Record<string, string> = { a: 'x', b: 'x', c: 'y', d: 'z', e: 'z' };
const areaOf = (id: string) => areas[id];
const roads = [{ from: 'a', to: 'b' }, { from: 'c', to: 'a' }, { from: 'd', to: 'a' }, { from: 'a', to: 'd' }, { from: 'e', to: 'd' }];

describe('the scope of a PR', () => {
  it('counts the files around the changed ones, not the imports between them', () => {
    const s = prScope(new Set(['a', 'b']), 2, new Set(['x']), roads, areaOf, 2);
    expect(s).toMatchObject({ files: 2, estates: 1, usedBy: 2, uses: 1, around: 2, level: 'small' });
    expect(scopeText(s).head).toBe('2 pliki w 1 osiedlu (zwykle PR rusza 2 osiedla)');
    expect(scopeText(s).around).toBe('Używa ich 2 pliki, same korzystają z 1 pliku; sieć sięga jeszcze 2 osiedli.');
  });
  it('is large over twice the usual estates or with very many files', () => {
    const est = (n: number) => new Set(Array.from({ length: n }, (_, i) => 'e' + i));
    expect(prScope(new Set(), 9, est(5), [], areaOf, 2).level).toBe('large');
    expect(prScope(new Set(), 9, est(4), [], areaOf, 2).level).toBe('usual');
    expect(prScope(new Set(), 41, est(1), [], areaOf, 2).level).toBe('large');
    // one estate more than a median of one is not yet a large PR
    expect(prScope(new Set(), 5, est(3), [], areaOf, 1).level).toBe('usual');
  });
});

describe('the direction of a street in a PR', () => {
  const road = (id: string) => ({ from: id[0], to: id[1] });
  const dir = (id: string) => streetDir({ t: 'pr', id: '1', ids: new Set(['a', 'b']) }, { roadIds: [id], fromBuildingId: id[0], toBuildingId: id[1], fromAreaId: null, toAreaId: null }, road, areaOf);
  it('out of the changed files, into them, or between them', () => { expect([dir('ad'), dir('ca'), dir('ab')]).toEqual(['out', 'in', 'internal']); });
});
