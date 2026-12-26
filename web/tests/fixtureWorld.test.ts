import { describe, expect, it } from 'vitest';
import { buildFixtureWorld } from '../src/data/fixtureWorld';
import { fixtureTurn } from '../src/data/fixtureTurn';

describe('fixture world conforms to the contract', () => {
  const w = buildFixtureWorld();
  const ids = new Set(w.buildings.map((b) => b.id));
  it('has the expected size', () => {
    expect(w.cities.length).toBeGreaterThanOrEqual(2);
    expect(w.buildings.length).toBeGreaterThanOrEqual(60);
    expect(w.buildings.length).toBeLessThanOrEqual(120);
    expect(ids.size).toBe(w.buildings.length);
  });
  it('keeps buildings inside their area and areas inside their parent and city', () => {
    const area = new Map(w.areas.map((a) => [a.id, a]));
    const inRect = (r: { x: number; z: number; w: number; d: number }, o: { x: number; z: number; w: number; d: number }) => {
      expect(r.x).toBeGreaterThanOrEqual(o.x - 1e-6);
      expect(r.z).toBeGreaterThanOrEqual(o.z - 1e-6);
      expect(r.x + r.w).toBeLessThanOrEqual(o.x + o.w + 1e-6);
      expect(r.z + r.d).toBeLessThanOrEqual(o.z + o.d + 1e-6);
    };
    for (const b of w.buildings) inRect(b, area.get(b.areaId)!.rect);
    for (const a of w.areas) {
      inRect(a.rect, w.cities.find((x) => x.id === a.cityId)!.rect);
      if (a.parentId) { const p = area.get(a.parentId)!; inRect(a.rect, p.rect); expect(a.depth).toBe(p.depth + 1); }
    }
    for (const c of w.cities) for (const d of w.cities) if (c !== d) {
      const a = c.rect, b = d.rect;
      expect(a.x + a.w <= b.x || b.x + b.w <= a.x || a.z + a.d <= b.z || b.z + b.d <= a.z).toBe(true);
    }
  });
  it('nests estates at least three levels deep in the frontend and has a central quarter of shared buildings', () => {
    const web = w.areas.filter((a) => a.cityId === 'c-web');
    expect(Math.max(...web.map((a) => a.depth))).toBeGreaterThanOrEqual(2);
    const central = w.areas.filter((a) => a.central);
    expect(central.length).toBeGreaterThanOrEqual(1);
    const inCentral = new Set(central.map((a) => a.id));
    const sharedHere = w.buildings.filter((b) => inCentral.has(b.areaId) && b.shared);
    expect(sharedHere.length).toBeGreaterThan(0);
    for (const name of ['DataTable', 'Button']) {
      const b = w.buildings.find((x) => x.name.startsWith(name))!;
      expect(b.shared).toBe(true);
      expect(b.usedBy.length).toBeGreaterThanOrEqual(3);
    }
    expect(w.buildings.some((b) => ['model', 'schema', 'types'].includes(b.kind as string))).toBe(false);
  });
  it('has data shapes with fields, roads with cargo and a first turn step that changes a shape', () => {
    expect(w.shapes.length).toBeGreaterThanOrEqual(10);
    for (const s of w.shapes) expect(s.fields.length).toBeGreaterThan(0);
    expect(new Set(w.shapes.map((s) => s.kind))).toEqual(new Set(['entity', 'schema', 'type']));
    expect(w.roads.filter((r) => r.cargo.length > 0).length).toBeGreaterThanOrEqual(10);
    const t = fixtureTurn('pr-42')!;
    expect(t.steps[0].changes.some((c) => c.shapeIds.length > 0)).toBe(true);
  });
  it('references only existing objects', () => {
    const shapes = new Set(w.shapes.map((s) => s.id));
    const areas = new Set(w.areas.map((a) => a.id));
    for (const g of w.gates) {
      expect(ids.has(g.buildingId)).toBe(true);
      for (const e of g.endpoints) for (const s of [e.request, e.response]) if (s) expect(shapes.has(s)).toBe(true);
    }
    for (const r of w.routes) {
      expect(ids.has(r.fromBuildingId) && ids.has(r.toBuildingId)).toBe(true);
      expect(r.points.length).toBeGreaterThan(2);
      for (const s of [r.cargo.request, r.cargo.response]) if (s) expect(shapes.has(s)).toBe(true);
    }
    for (const r of w.roads) {
      expect(ids.has(r.from) && ids.has(r.to)).toBe(true);
      for (const s of r.cargo) expect(shapes.has(s)).toBe(true);
    }
    for (const b of w.buildings) for (const a of b.usedBy) expect(areas.has(a)).toBe(true);
    for (const s of w.shapes) for (const b of [...s.writers, ...s.readers, ...s.users]) expect(ids.has(b)).toBe(true);
    for (const s of w.smells) for (const b of s.buildingIds) expect(ids.has(b)).toBe(true);
    const t = fixtureTurn('pr-42')!;
    for (const e of t.events) { if (e.buildingId) expect(ids.has(e.buildingId)).toBe(true); for (const s of e.shapeIds) expect(shapes.has(s)).toBe(true); }
    for (const s of t.steps) for (const c of s.changes) { if (c.buildingId) expect(ids.has(c.buildingId)).toBe(true); for (const x of c.shapeIds) expect(shapes.has(x)).toBe(true); }
  });
});
