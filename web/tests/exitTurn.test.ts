import { describe, expect, it } from 'vitest';
import { readUrl, selAfterTurn, urlQuery, type UrlState } from '../src/app/state';

describe('leaving a PR turn ("Zakończ przegląd")', () => {
  const inTurn = (sel: string, view = ''): UrlState => readUrl(`?project=shop&pr=pr-7${view}&sel=${sel}`);
  const after = (s: UrlState): string => urlQuery({ ...s, pr: null, view: 'przed', sel: selAfterTurn(s.sel, s.view === 'po') });

  it('drops pr, view and the change card from the URL', () => {
    const s = inTurn(encodeURIComponent('ch:web/src/cart.ts'), '&view=po');
    expect(s.pr).toBe('pr-7');
    expect(s.view).toBe('po');
    const q = new URLSearchParams(after(s));
    expect(q.get('pr')).toBeNull();
    expect(q.get('view')).toBeNull();
    expect(q.get('sel')).toBeNull();
    expect(q.get('project')).toBe('shop');
  });

  it('keeps a plain place of the map, drops what belongs to the turn', () => {
    expect(selAfterTurn({ t: 'b', id: 'b-1' }, false)).toEqual({ t: 'b', id: 'b-1' });
    expect(selAfterTurn({ t: 'a', id: 'a-1' }, false)).toEqual({ t: 'a', id: 'a-1' });
    for (const t of ['ch', 'ev', 'pd', 'grp'] as const) expect(selAfterTurn({ t, id: 'x' }, false)).toBeNull();
    // "Po" of a proposal: its ids are of the town after the PR
    expect(selAfterTurn({ t: 'b', id: 'b-1' }, true)).toBeNull();
    expect(selAfterTurn(null, false)).toBeNull();
    const q = new URLSearchParams(after(inTurn('b:b-1')));
    expect(q.get('sel')).toBe('b:b-1');
    expect(q.get('pr')).toBeNull();
  });
});
