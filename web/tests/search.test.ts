import { describe, expect, it } from 'vitest';
import { buildIndex, norm, normalizeSymbols, pickIntent, search, searchIn, symbolEntries, typeLabel, useCaseEntries, type SymbolIndex } from '../src/logic/search';
import type { UseCase } from '../src/logic/usecases';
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
  it('finds gates and data shapes', () => {
    expect(search(idx, '/api/orders').some((h) => h.type === 'gate')).toBe(true);
    expect(search(idx, 'DiscountCode')[0]).toMatchObject({ type: 'shape' });
    expect(search(idx, 'CartOut')[0]).toMatchObject({ type: 'shape' });
  });
  it('requires every token and limits results', () => {
    expect(search(idx, 'cart zzzz')).toEqual([]);
    expect(search(idx, 'a', 5).length).toBe(5);
    expect(search(idx, '   ')).toEqual([]);
  });
});

describe('search over symbols, abstractions and use cases', () => {
  const world = buildFixtureWorld();
  const idx = buildIndex(world);
  const b0 = world.buildings[0], b1 = world.buildings[1];
  const sym: SymbolIndex = {
    sha: 'x', truncated: false,
    files: [[b0.path, b0.id], [b1.path, b1.id], ['gone.py', 'b-gone']],
    symbols: [
      ['StackPack', 'class', 0, 3], ['StackPack.detect', 'method', 0, 7], ['StackPackLoader', 'class', 1, 1],
      ['run_claude', 'function', 1, 20], ['run_claude_fast', 'function', 1, 40], ['detect', 'function', 1, 60],
      ['Ghost', 'class', 2, 1],
    ],
  };
  const known = new Set(world.buildings.map((b) => b.id));
  const syms = symbolEntries(sym, (id) => known.has(id));

  it('makes entries with Polish type labels, the file as the sub line and the building', () => {
    expect(syms).toHaveLength(6);
    const cls = syms.find((e) => e.label === 'StackPack')!;
    expect(cls).toMatchObject({ type: 'class', sub: `${b0.path}:3`, bid: b0.id, line: 3 });
    expect([typeLabel('class'), typeLabel('interface'), typeLabel('function'), typeLabel('method'), typeLabel('abstraction'), typeLabel('usecase')])
      .toEqual(['klasa', 'interfejs', 'funkcja', 'metoda', 'abstrakcja', 'proces']);
    expect(syms.some((e) => e.label === 'Ghost')).toBe(false);
  });

  it('ranks the exact name first, then prefixes, then the rest', () => {
    const hits = searchIn([idx, syms], 'StackPack');
    expect(hits.slice(0, 3).map((h) => h.label)).toEqual(['StackPack', 'StackPack.detect', 'StackPackLoader']);
    expect(searchIn([idx, syms], 'run_claude').map((h) => h.label).slice(0, 2)).toEqual(['run_claude', 'run_claude_fast']);
  });

  it('a method matches by its own name, next to the function of that name', () => {
    const hits = searchIn([syms], 'detect').map((h) => h.label);
    expect(hits.slice(0, 2).sort()).toEqual(['StackPack.detect', 'detect']);
    expect(searchIn([syms], 'stackpack detect')[0].label).toBe('StackPack.detect');
  });

  it('a file name still wins over the symbols in that file', () => {
    expect(searchIn([idx, syms], b1.name)[0]).toMatchObject({ type: 'building', id: b1.id });
  });

  it('respects the limit over several indexes', () => {
    expect(searchIn([idx, syms], 'a', 15)).toHaveLength(15);
  });

  it('lists abstractions on their building', () => {
    const hit = search(idx, 'PaymentGateway').find((h) => h.type === 'abstraction')!;
    expect(hit).toBeTruthy();
    expect(hit.sub).toContain('payments/gateway.py:12');
    expect(pickIntent(hit)).toEqual({ sel: { t: 'b', id: hit.bid }, line: 12, name: 'PaymentGateway' });
  });

  it('lists a class that is also an abstraction once', () => {
    const ab = world.abstractions.find((a) => a.buildingId && a.line)!;
    const twin = symbolEntries({ sha: '', truncated: false, files: [[ab.path, ab.buildingId!]], symbols: [[ab.name, 'class', 0, ab.line!]] }, () => true);
    const hits = searchIn([idx, twin], ab.name).filter((h) => h.label === ab.name);
    expect(hits).toHaveLength(1);
    expect(hits[0].type).toBe('class');
  });

  it('lists use cases', () => {
    const uc = { id: 'uc-1', name: 'Złożenie zamówienia', kind: 'endpoint', entry: { path: 'orders/api.py', line: 3, label: '', function: 'place_order' } } as unknown as UseCase;
    const hits = searchIn([useCaseEntries([uc])], 'zlozenie');
    expect(hits[0]).toMatchObject({ type: 'usecase', id: 'uc-1', sub: 'endpoint · orders/api.py' });
    expect(searchIn([useCaseEntries([uc])], 'place_order')).toHaveLength(1);
    expect(pickIntent(hits[0])).toEqual({ usecase: 'uc-1' });
  });

  it('turns every kind of hit into a selection to fly to', () => {
    const one = (t: string) => idx.find((e) => e.type === t)!;
    expect(pickIntent(one('building'))).toEqual({ sel: { t: 'b', id: one('building').id } });
    expect(pickIntent(one('area'))).toEqual({ sel: { t: 'a', id: one('area').id } });
    expect(pickIntent(one('gate'))).toEqual({ sel: { t: 'g', id: one('gate').id } });
    expect(pickIntent(one('endpoint'))).toEqual({ sel: { t: 'ep', id: one('endpoint').id } });
    expect(pickIntent(one('shape'))).toEqual({ sel: { t: 'sh', id: one('shape').id } });
    expect(pickIntent(one('resource'))).toEqual({ sel: { t: 'rs', id: one('resource').id } });
    const fn = syms.find((e) => e.label === 'run_claude')!;
    expect(pickIntent(fn)).toEqual({ sel: { t: 'b', id: b1.id }, line: 20, name: 'run_claude' });
  });

  it('normalises the symbols answer', () => {
    const n = normalizeSymbols({ sha: 's', files: [['a.py', 'b-a'], 'bad'], truncated: true,
      symbols: [['A', 'class', 0, 1], ['B', 'enum', 0, 2], ['C', 'class', 5, 1], ['D', 'class', 1, 1], ['', 'class', 0, 1], ['E', 'method', 0, 0]] });
    expect(n.symbols).toEqual([['A', 'class', 0, 1]]);
    expect(n.truncated).toBe(true);
    expect(normalizeSymbols(null)).toEqual({ sha: '', files: [], symbols: [], truncated: false });
  });
});
