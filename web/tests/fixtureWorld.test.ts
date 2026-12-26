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
  it('keeps buildings inside their district and districts inside their city', () => {
    for (const b of w.buildings) {
      const d = w.districts.find((x) => x.id === b.districtId)!;
      expect(b.x).toBeGreaterThanOrEqual(d.rect.x);
      expect(b.z).toBeGreaterThanOrEqual(d.rect.z);
      expect(b.x + b.w).toBeLessThanOrEqual(d.rect.x + d.rect.w);
      expect(b.z + b.d).toBeLessThanOrEqual(d.rect.z + d.rect.d);
    }
    for (const d of w.districts) {
      const c = w.cities.find((x) => x.id === d.cityId)!.rect;
      expect(d.rect.x + d.rect.w).toBeLessThanOrEqual(c.x + c.w);
      expect(d.rect.z + d.rect.d).toBeLessThanOrEqual(c.z + c.d);
    }
  });
  it('references only existing objects', () => {
    const schemas = new Set(w.schemas.map((s) => s.id));
    for (const g of w.gates) {
      expect(ids.has(g.buildingId)).toBe(true);
      for (const e of g.endpoints) for (const s of [e.request, e.response]) if (s) expect(schemas.has(s)).toBe(true);
    }
    for (const r of w.routes) {
      expect(ids.has(r.fromBuildingId) && ids.has(r.toBuildingId)).toBe(true);
      expect(r.points.length).toBeGreaterThan(2);
    }
    for (const r of w.roads) expect(ids.has(r.from) && ids.has(r.to)).toBe(true);
    for (const s of w.smells) for (const b of s.buildingIds) expect(ids.has(b)).toBe(true);
    const t = fixtureTurn('pr-42')!;
    for (const e of t.events) if (e.buildingId) expect(ids.has(e.buildingId)).toBe(true);
    for (const s of t.steps) for (const c of s.changes) if (c.buildingId) expect(ids.has(c.buildingId)).toBe(true);
  });
});
