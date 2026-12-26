import { describe, expect, it } from 'vitest';
import { buildIndex, norm, search } from '../src/logic/search';
import { buildFixtureWorld } from '../src/data/fixtureWorld';

describe('search', () => {
  const idx = buildIndex(buildFixtureWorld());
  it('normalises Polish diacritics', () => { expect(norm('Zamówienia Łódź')).toBe('zamowienia lodz'); });
  it('finds buildings by file name first', () => {
    const hits = search(idx, 'discounts');
    expect(hits[0]).toMatchObject({ type: 'building', label: 'discounts.py' });
  });
  it('finds endpoints by method and path', () => {
    const hits = search(idx, 'post cart/discount');
    expect(hits[0]).toMatchObject({ type: 'endpoint', label: 'POST /api/cart/discount' });
  });
  it('finds gates, entities and schemas', () => {
    expect(search(idx, '/api/orders').some((h) => h.type === 'gate')).toBe(true);
    expect(search(idx, 'DiscountCode')[0]).toMatchObject({ type: 'entity' });
    expect(search(idx, 'CartOut')[0]).toMatchObject({ type: 'schema' });
  });
  it('requires every token and limits results', () => {
    expect(search(idx, 'cart zzzz')).toEqual([]);
    expect(search(idx, 'a', 5).length).toBe(5);
    expect(search(idx, '   ')).toEqual([]);
  });
});
