import { describe, expect, it } from 'vitest';
import { normalizeDetail, normalizeTurn, normalizeWorld } from '../src/data/normalize';
import type { BuildingDetail, Turn, World } from '../src/types';

const city = { id: 'c1', name: 'Serwer', rect: { x: 0, z: 0, w: 50, d: 50 } };
const bld = (id: string, extra: object = {}) => ({ id, cityId: 'c1', path: id, name: id, kind: 'service', x: 1, z: 1, w: 3, d: 3, ...extra });

describe('tolerance to an older or mid-change server', () => {
  it('synthesizes one area per city when areas are missing and defaults shapes, cargo and sharing', () => {
    const w = normalizeWorld({ cities: [city], buildings: [bld('a'), bld('b', { usedBy: ['x', 'y'] })], roads: [{ id: 'r', from: 'a', to: 'b', scope: 'district' }],
      routes: [], gates: [], smells: [] } as unknown as World);
    expect(w.areas).toHaveLength(1);
    expect(w.areas[0]).toMatchObject({ id: 'city-area:c1', cityId: 'c1', parentId: null, depth: 0, buildings: 2 });
    expect(w.buildings.every((b) => b.areaId === 'city-area:c1')).toBe(true);
    expect(w.buildings.map((b) => b.shared)).toEqual([false, true]);
    expect(w.shapes).toEqual([]);
    expect(w.roads[0]).toMatchObject({ scope: 'area', cargo: [] });
    expect(w.stats.shapes).toBe(0);
  });
  it('keeps legacy districts as areas and maps legacy entities/schemas to shapes', () => {
    const w = normalizeWorld({ cities: [city], districts: [{ id: 'd1', cityId: 'c1', name: 'api', rect: { x: 0, z: 0, w: 20, d: 20 } }],
      buildings: [bld('a', { districtId: 'd1', kind: 'model' })], entities: [{ id: 'e1', name: 'Order', fields: [{ name: 'id', type: 'int' }] }],
      schemas: [{ id: 's1', name: 'OrderOut', fields: [] }], roads: [], routes: [], gates: [], smells: [] } as unknown as World);
    expect(w.areas.map((a) => a.id)).toEqual(['d1']);
    expect(w.buildings[0].areaId).toBe('d1');
    expect(w.buildings[0].kind).toBe('other');
    expect(w.shapes.map((s) => [s.id, s.kind])).toEqual([['e1', 'entity'], ['s1', 'schema']]);
  });
  it('fills missing detail and turn fields', () => {
    const d = normalizeDetail({ id: 'a' } as unknown as BuildingDetail);
    expect(d.exports).toEqual([]);
    expect(d.props).toEqual([]);
    expect(d.shapes).toEqual([]);
    const t = normalizeTurn({ steps: [{ changes: [{ file: 'x' }] }], events: [{ id: 'e' }] } as unknown as Turn);
    expect(t.steps[0].changes[0].shapeIds).toEqual([]);
    expect(t.events[0].shapeIds).toEqual([]);
  });
  it('fills the homestead, boundary, preview and refactor fields an older server leaves out', () => {
    const w = normalizeWorld({ project: { key: 'k' }, cities: [city], buildings: [bld('a')], areas: [{ id: 'ar', cityId: 'c1', parentId: null, name: 'a', path: 'a', depth: 0, rect: { x: 0, z: 0, w: 9, d: 9 } }],
      roads: [], routes: [], gates: [], smells: [] } as unknown as World);
    expect(w.buildings[0]).toMatchObject({ house: { x: 1, z: 1, w: 3, d: 3 }, annexes: [], preview: null });
    expect(w.areas[0].boundary).toBeNull();
    expect(w.project).toMatchObject({ key: 'k', preview: null, hypothetical: false });
    const t = normalizeTurn({ steps: [{ changes: [{ path: 'x', annex: 'stories' }, { path: 'y', annex: 'banner' }] }], events: [] } as unknown as Turn);
    expect(t.after).toBe(false);
    expect(t.contexts).toEqual([]);
    expect(t.steps[0].changes.map((c) => c.annex)).toEqual(['stories', null]);
    const t2 = normalizeTurn({ steps: [], events: [], after: true, plan: { basis: 'refactor', note: 'n', dependencies: [], endpoints: [], resources: [] } } as unknown as Turn);
    expect(t2.after).toBe(true);
    expect(t2.plan?.basis).toBe('refactor');
  });
});
