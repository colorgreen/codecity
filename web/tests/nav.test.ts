import { describe, expect, it } from 'vitest';
import { backStep, mapSearch, NavStack, planEnter, popAction, urlView } from '../src/logic/nav';

const snap = (n: number) => () => ({ cam: n });

describe('navigation: one way back (logic/nav.ts)', () => {
  it('plans how a view enters: first over the map, same kind, over a host, back down to a waiting view, in place', () => {
    expect(planEnter([], 'pr')).toBe('first');
    expect(planEnter([{ kind: 'pr', id: '1' }], 'pr')).toBe('same');
    expect(planEnter([{ kind: 'chronicle', id: null }], 'pr')).toBe('over');
    expect(planEnter([{ kind: 'tour', id: null }], 'pr')).toBe('over');
    expect(planEnter([{ kind: 'chronicle', id: null }, { kind: 'pr', id: '1' }], 'chronicle')).toBe('unwind');
    expect(planEnter([{ kind: 'uc', id: 'a' }], 'pr')).toBe('replace');
    // a host does not stack over another host
    expect(planEnter([{ kind: 'tour', id: null }], 'chronicle')).toBe('replace');
  });

  it('keeps the map once, at the first view, and gives it back with "← Mapa"', () => {
    const st = new NavStack<{ cam: number }>();
    let r = st.enter({ kind: 'uc', id: 'a' }, snap(1));
    expect(r.plan).toBe('first');
    // another process, then a PR in its place: the map kept is still the first one
    r = st.enter({ kind: 'uc', id: 'b' }, snap(2));
    expect(r.plan).toBe('same');
    r = st.enter({ kind: 'pr', id: '7' }, snap(3));
    expect(r.exited).toEqual([{ kind: 'uc', id: 'b' }]);
    expect(st.views).toEqual([{ kind: 'pr', id: '7' }]);
    const h = st.home();
    expect(h.exited).toEqual([{ kind: 'pr', id: '7' }]);
    expect(h.restore).toEqual({ cam: 1 });
    expect(st.active).toBe(false);
    // nothing on: home has nothing to give back
    expect(st.home()).toEqual({ exited: [], restore: null });
  });

  it('a PR opened from the chronicle waits on it: back returns to the chronicle, home leaves both', () => {
    const st = new NavStack<{ cam: number }>();
    st.enter({ kind: 'chronicle', id: null }, snap(1));
    const r = st.enter({ kind: 'pr', id: '7' }, snap(2));
    expect(r.plan).toBe('over');
    expect(r.suspended).toEqual({ kind: 'chronicle', id: null });
    const b = st.back();
    expect(b.exited).toEqual({ kind: 'pr', id: '7' });
    expect(b.resumed).toEqual({ kind: 'chronicle', id: null });
    expect(b.restore).toBeNull();
    st.enter({ kind: 'pr', id: '8' }, snap(3));
    const h = st.home();
    expect(h.exited.map((v) => v.kind)).toEqual(['pr', 'chronicle']);
    expect(h.restore).toEqual({ cam: 1 });
  });

  it('entering a waiting view again unwinds the views over it (no duplicate on the stack)', () => {
    const st = new NavStack<{ cam: number }>();
    st.enter({ kind: 'chronicle', id: null }, snap(1));
    st.enter({ kind: 'pr', id: '7' }, snap(2));
    const r = st.enter({ kind: 'chronicle', id: null }, snap(3));
    expect(r.plan).toBe('unwind');
    expect(r.exited).toEqual([{ kind: 'pr', id: '7' }]);
    expect(r.resumed).toEqual({ kind: 'chronicle', id: null });
    expect(st.views).toEqual([{ kind: 'chronicle', id: null }]);
  });

  it('a view closed by its own control takes the views over it along; the last one gives the map back', () => {
    const st = new NavStack<{ cam: number }>();
    st.enter({ kind: 'tour', id: null }, snap(1));
    st.enter({ kind: 'pr', id: '7' }, snap(2));
    expect(st.close('uc')).toEqual({ exited: [], resumed: null, restore: null });
    const c = st.close('pr');
    expect(c.resumed).toEqual({ kind: 'tour', id: null });
    st.enter({ kind: 'pr', id: '8' }, snap(3));
    const all = st.close('tour');
    expect(all.exited.map((v) => v.kind)).toEqual(['pr', 'tour']);
    expect(all.restore).toEqual({ cam: 1 });
  });

  it('reset drops everything without a map to bring back (another project)', () => {
    const st = new NavStack<{ cam: number }>();
    st.enter({ kind: 'pr', id: '7' }, snap(1));
    expect(st.reset()).toEqual([{ kind: 'pr', id: '7' }]);
    expect(st.snapshot).toBeNull();
    expect(st.back()).toEqual({ exited: null, resumed: null, restore: null });
  });

  it('the bar\'s back step: the waiting view, else the list the view was picked from, else none', () => {
    expect(backStep([], 'uc')).toBeNull();
    expect(backStep([{ kind: 'uc', id: 'a' }], 'uc')).toEqual({ to: 'list', kind: 'uc' });
    expect(backStep([{ kind: 'uc', id: 'a' }], 'pr')).toBeNull();
    expect(backStep([{ kind: 'pr', id: '1' }], null)).toBeNull();
    expect(backStep([{ kind: 'chronicle', id: null }, { kind: 'pr', id: '1' }], 'pr')).toEqual({ to: 'view', kind: 'chronicle' });
  });

  it('reads a view from a URL (a PR wins) and the plain map under a deep link', () => {
    expect(urlView('?project=friday&pr=pr-1000&uc=x')).toEqual({ kind: 'pr', id: 'pr-1000' });
    expect(urlView('?project=friday&uc=checkout')).toEqual({ kind: 'uc', id: 'checkout' });
    expect(urlView('?project=friday&sel=b:x')).toBeNull();
    expect(mapSearch('?project=friday&pr=pr-1&view=po&sel=ev:3&mode=ruch')).toBe('?project=friday&mode=ruch');
    // a selection outside a PR is a plain place of the map: it stays
    expect(mapSearch('?project=friday&uc=checkout&sel=b:x')).toBe('?project=friday&sel=b%3Ax');
    expect(mapSearch('?pr=pr-1')).toBe('');
  });

  it('a popstate: our own step back is ignored, Back from a view leaves it, Forward onto a view opens it', () => {
    expect(popAction(true, true, null)).toBe('ignore');
    expect(popAction(true, false, null)).toBe('leave');
    expect(popAction(true, false, { kind: 'pr', id: '1' })).toBe('leave');
    expect(popAction(false, false, { kind: 'pr', id: '1' })).toBe('open');
    expect(popAction(false, false, null)).toBe('ignore');
  });
});
