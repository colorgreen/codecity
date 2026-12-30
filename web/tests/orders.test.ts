// "Zlecenia": tolerant parsing, the three sections, where a row leads and which orders are news (logic/orders.ts).
import { describe, expect, it } from 'vitest';
import { news, normalizeOrders, orderGroups, phaseLabel, placeName, placeOf, whatOf, type Order } from '../src/logic/orders';
import { fixtureOrders } from '../src/data/fixtureOrders';

const raw = (x: object) => ({ id: 'issue-1', kind: 'issue', title: 'T', path: 'app/a.py', phase: 'pr', status: 'attention', buildingIds: ['b1'], state: 's1', unseen: true, ...x });
const order = (x: object): Order => normalizeOrders({ available: true, items: [raw(x)] }).items[0];

describe('parsing', () => {
  it('drops malformed rows and unknown phases, and links that are not http', () => {
    const got = normalizeOrders({ available: true, items: [raw({ pr: { number: 5, url: 'javascript:x' } }), raw({ phase: 'teleported' }), raw({ phase: 'toString' }), { phase: 'pr' }, null] });
    expect(got.items.map((o) => [o.id, o.pr])).toEqual([['issue-1', { number: 5, url: null }]]);
    expect(normalizeOrders(null)).toEqual({ available: false, reason: null, items: [] });
  });
});

describe('the list', () => {
  it('puts what needs a look first, whatever its phase, the latest news on top', () => {
    const g = orderGroups([order({ id: 'a', updatedAt: '2026-12-01' }), order({ id: 'b', updatedAt: '2026-12-02', phase: 'merged', status: 'finished' }),
      order({ id: 'c', phase: 'running', status: 'active', unseen: false }), order({ id: 'd', unseen: false })]);
    expect([g.check, g.active, g.seen].map((l) => l.map((o) => o.id))).toEqual([['b', 'a'], ['c'], ['d']]);
  });
  it('names the place and what happened', () => {
    expect(placeName(order({ path: 'src/app/a.py' }))).toBe('app/a.py');
    expect(whatOf(order({ title: 'Refaktor a.py: Wydziel: rabaty' }))).toBe('Wydziel: rabaty');
    expect(placeName(order({ path: null, issue: { number: 7 } }))).toBe('#7');
    expect(phaseLabel(order({ pr: { number: 5 } }))).toBe('PR #5 czeka na odbiór');
    expect(phaseLabel(order({ kind: 'assessment', phase: 'ready' }))).toBe('ocena gotowa');
    expect(phaseLabel(order({ kind: 'assessment', phase: 'failed' }))).toBe('ocena się nie udała');
  });
  it('leads to the building, for an estate split to the estate, or nowhere', () => {
    expect(placeOf(order({ areaId: 'x' }))).toEqual({ t: 'b', id: 'b1' });
    expect(placeOf(order({ buildingIds: [], areaId: 'x' }))).toEqual({ t: 'a', id: 'x' });
    expect(placeOf(order({ buildingIds: [] }))).toBeNull();
  });
});

describe('news', () => {
  it('is an order that needs a look for a new reason', () => {
    const waiting = order({}), merged = order({ phase: 'merged', state: 's2' });
    expect(news([], [waiting])).toEqual([waiting]);
    expect(news([waiting], [waiting])).toEqual([]);
    expect(news([waiting], [merged])).toEqual([merged]);
    expect(news([waiting], [order({ unseen: false })])).toEqual([]);
  });
});

it('the fixture shows every section', () => {
  const g = orderGroups(fixtureOrders([{ id: 'b1', path: 'a.py' }], [{ id: 'a1', path: 'app' }]).items);
  expect([g.check.length, g.active.length, g.seen.length]).toEqual([3, 2, 1]);
});
