import { describe, expect, it } from 'vitest';
import { AreaTree, LABEL_MIN_PX, areaLabelWanted, areaLevel, isAnnex, labelDepth } from '../src/logic/areas';
import { areasFromPaths, layoutCity } from '../src/data/fixtureLayout';
import type { Area } from '../src/types';

const A = (id: string, parentId: string | null, depth: number, cityId = 'c'): Area =>
  ({ id, cityId, parentId, name: id, path: id, depth, rect: { x: 0, z: 0, w: 10, d: 10 }, buildings: 0, central: false, moved: false });

describe('area tree', () => {
  const areas = [A('d1', null, 0), A('e1', 'd1', 1), A('m1', 'e1', 2), A('e2', 'd1', 1), A('d2', null, 0), A('x', 'missing', 1)];
  const t = new AreaTree(areas, [{ id: 'b1', areaId: 'm1' }, { id: 'b2', areaId: 'e1' }, { id: 'b3', areaId: 'd2' }]);
  it('walks chains, subtrees and districts', () => {
    expect(t.chain('m1').map((a) => a.id)).toEqual(['d1', 'e1', 'm1']);
    expect([...t.subtree('d1')].sort()).toEqual(['d1', 'e1', 'e2', 'm1']);
    expect(t.district('m1')!.id).toBe('d1');
    expect(t.label('m1')).toBe('d1 › e1 › m1');
    expect(t.districts('c').map((a) => a.id)).toEqual(['d1', 'd2', 'x']); // an orphan becomes a root
    expect(t.contains('d1', 'm1')).toBe(true);
    expect(t.contains('e2', 'm1')).toBe(false);
  });
  it('collects buildings of the whole subtree and only direct ones', () => {
    expect(t.buildingsIn('d1').sort()).toEqual(['b1', 'b2']);
    expect(t.directBuildings('e1')).toEqual(['b2']);
    expect(t.buildingsIn('nope')).toEqual([]);
  });
});

describe('area label LOD', () => {
  it('names levels by depth', () => {
    expect([0, 1, 2, 5].map(areaLevel)).toEqual(['district', 'estate', 'mini', 'mini']);
  });
  it('shows deeper labels only when their area is larger on screen', () => {
    const view = 1000;
    expect(areaLabelWanted(0, LABEL_MIN_PX.district - 1, view)).toBe(false);
    expect(areaLabelWanted(0, LABEL_MIN_PX.district, view)).toBe(true);
    expect(areaLabelWanted(1, 120, view)).toBe(false);
    expect(areaLabelWanted(1, 200, view)).toBe(true);
    expect(areaLabelWanted(2, 200, view)).toBe(false);
    expect(areaLabelWanted(2, 300, view)).toBe(true);
  });
  it('hides an estate label once its estate fills the screen, but never the district', () => {
    expect(areaLabelWanted(1, 2000, 1000)).toBe(false);
    expect(areaLabelWanted(0, 5000, 1000)).toBe(true);
  });
});

describe('fixture geography from paths', () => {
  const paths = ['src/main.ts', 'src/features/orders/list/A.tsx', 'src/features/orders/list/B.tsx', 'src/features/orders/detail/C.tsx',
    'src/features/orders/detail/D.tsx', 'src/features/cart/E.tsx', 'src/features/cart/F.tsx', 'src/lone/only/G.ts', 'src/deep/one/two/H.ts', 'src/deep/one/two/I.ts'];
  const { areas, areaOf } = areasFromPaths('c', 'src', paths);
  const byPath = (p: string) => areas.find((a) => a.path === p);
  it('turns directories with two or more files into nested areas', () => {
    expect(byPath('src/features')!.depth).toBe(0);
    expect(byPath('src/features/orders')!.depth).toBe(1);
    expect(byPath('src/features/orders/list')!.depth).toBe(2);
    expect(areaOf.get('src/features/orders/list/A.tsx')).toBe(byPath('src/features/orders/list')!.id);
  });
  it('collapses single-child chains and puts lone files into the parent (or the root area)', () => {
    expect(byPath('src/deep/one/two')!.name).toBe('deep/one/two');
    const root = areas.find((a) => a.id === 'a-c-root')!;
    expect(root.files.sort()).toEqual(['src/lone/only/G.ts', 'src/main.ts']);
    for (const p of paths) expect(areaOf.has(p)).toBe(true);
  });
  it('packs children inside parents without overlap', () => {
    const out = layoutCity({ areas, links: [] }, [0, 0]);
    for (const a of areas) {
      const r = out.rects.get(a.id)!;
      if (a.parentId) {
        const p = out.rects.get(a.parentId)!;
        expect(r.x >= p.x && r.z >= p.z && r.x + r.w <= p.x + p.w + 1e-6 && r.z + r.d <= p.z + p.d + 1e-6).toBe(true);
      }
      for (const b of areas) if (b !== a && b.parentId === a.parentId) {
        const s = out.rects.get(b.id)!;
        expect(r.x + r.w <= s.x || s.x + s.w <= r.x || r.z + r.d <= s.z || s.z + s.d <= r.z).toBe(true);
      }
    }
    for (const p of paths) expect(out.lots.has(p)).toBe(true);
  });
});

describe('annex areas', () => {
  const a = (id: string, name: string, parentId: string | null, depth: number, path: string): Area => ({
    id, cityId: 'c', parentId, name, path, depth, rect: { x: 0, z: 0, w: 1, d: 1 }, buildings: 1, central: false, moved: false,
  });
  const list = [a('a1', 'lib', null, 0, 'src/lib'), a('a2', 'lib (aneks)', null, 0, 'src/lib'), a('a3', 'x', 'a1', 1, 'src/lib/x')];
  it('recognises an annex and labels it at estate level', () => {
    expect(isAnnex(list[1])).toBe(true);
    expect(isAnnex(list[0])).toBe(false);
    expect(labelDepth(list[1])).toBe(1);
    expect(labelDepth(list[0])).toBe(0);
    expect(labelDepth(list[2])).toBe(1);
  });
  it('keeps areas with the same path apart', () => {
    const t = new AreaTree(list, [{ id: 'b1', areaId: 'a2' }, { id: 'b2', areaId: 'a1' }]);
    expect(t.districts('c').map((x) => x.id)).toEqual(['a1', 'a2']);
    expect(t.buildingsIn('a1')).toEqual(['b2']);
    expect(t.buildingsIn('a2')).toEqual(['b1']);
  });
});
