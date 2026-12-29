import { describe, expect, it } from 'vitest';
import { headline, isEmpty, moveText, normalizeWhatChanged, prText, readSeen, saveSeen, type KV } from '../src/logic/whatsnew';

const at = (path: string, symbol: string | null = null) => ({ path, symbol, buildingId: null, prs: [] });

describe('the commit seen last', () => {
  it('is kept per project', () => {
    const m = new Map<string, string>(), s: KV = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { m.set(k, v); } };
    saveSeen(s, 'a', 'abc');
    expect([readSeen(s, 'a'), readSeen(s, 'b'), readSeen(null, 'a')]).toEqual(['abc', null, null]);
  });
  it('survives a browser without storage', () => {
    const s: KV = { getItem: () => { throw new Error('x'); }, setItem: () => { throw new Error('x'); } };
    expect(() => saveSeen(s, 'a', 'abc')).not.toThrow();
    expect(readSeen(s, 'a')).toBeNull();
  });
});

describe('the answer in words', () => {
  it('counts only what there is, from the totals', () => {
    const w = normalizeWhatChanged({ commits: 2, filesChanged: 5, prs: [{ number: 3, title: 'x', sha: 's', at: '' }, { number: 4, title: 'y', sha: 't', at: '' }],
      totals: { moves: 70, filesMoved: 1, areasAdded: 1 } });
    expect(headline(w)).toBe('2 PR-y, 5 plików, 71 przeniesień, 1 nowe osiedle');
  });
  it('counts commits when the list of PRs was cut', () => {
    expect(headline(normalizeWhatChanged({ commits: 239, filesChanged: 1, prs: [{ number: 3 }] }))).toBe('239 commitów, 1 plik');
  });
  it('takes a broken answer as an empty one', () => {
    const w = normalizeWhatChanged(null);
    expect([isEmpty(w), w.moves, w.plan]).toEqual([true, [], null]);
  });
  it('says from where to where a definition moved', () => {
    const move = (a: ReturnType<typeof at>, b: ReturnType<typeof at>) => moveText({ kind: 'function', name: 'f', from: a, to: b, prs: [] });
    expect(move(at('a/svc.py', 'Svc.f'), at('b/mail.py', 'f'))).toEqual({ from: 'Svc (svc.py)', to: 'mail.py' });
    expect(move(at('a/x.py', 'f'), at('b/x.py', 'f'))).toEqual({ from: 'a/x.py', to: 'b/x.py' });
    expect(move(at('core/github.py', 'f'), at('forge/github/__init__.py', 'f')).to).toBe('github/__init__.py');
    expect(prText([1, 2])).toBe('#1, #2');
  });
});
