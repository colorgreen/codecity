import { describe, expect, it } from 'vitest';
import { KINDS, KIND_INFO, KIND_TOP, LANDMARKS, normalizeBuilding, normalizeKind, sizeFromWidth, modelTop } from '../src/logic/kinds';
import { normalizeWorld } from '../src/data/normalize';
import { buildFixtureWorld } from '../src/data/fixtureWorld';
import { buildCatalogWorld } from '../src/data/catalogWorld';
import { buildIndex, search } from '../src/logic/search';
import type { Building, World } from '../src/types';

describe('building kinds', () => {
  it('has the seventeen kinds of the contract with Polish names and roles (data-only kinds are cargo now)', () => {
    expect(KINDS).toHaveLength(17);
    expect(KINDS).toEqual(['controller', 'service', 'repository', 'integration', 'job', 'security', 'config',
      'entry', 'util', 'page', 'component', 'layout', 'hook', 'store', 'client', 'infra', 'other']);
    expect(KIND_INFO.layout.name).toBe('kościół');
    expect(KIND_INFO.job.name).toBe('młyn');
    for (const k of KINDS) expect(KIND_INFO[k].role.length).toBeGreaterThan(3);
  });
  it('maps the kinds of an older server and treats unknown kinds as other', () => {
    expect(normalizeKind('workshop')).toBe('service');
    expect(normalizeKind('gatehouse')).toBe('controller');
    expect(normalizeKind('granary')).toBe('other');
    for (const k of ['model', 'schema', 'types']) expect(normalizeKind(k)).toBe('other');
    expect(normalizeKind('stall')).toBe('component');
    expect(normalizeKind('tower')).toBe('security');
    expect(normalizeKind('hall')).toBe('entry');
    expect(normalizeKind('house')).toBe('other');
    expect(normalizeKind('church')).toBe('other');
    expect(normalizeKind(undefined)).toBe('other');
    expect(normalizeKind('toString')).toBe('other');
    for (const k of KINDS) expect(normalizeKind(k)).toBe(k);
  });
  it('derives a missing size from the footprint width', () => {
    expect([2.5, 3.5, 4.5, 5.5].map(sizeFromWidth)).toEqual([1, 2, 3, 4]);
    expect(sizeFromWidth(1)).toBe(1);
    expect(sizeFromWidth(9)).toBe(4);
    expect(sizeFromWidth(NaN)).toBe(1);
  });
  it('normalises an old-server world in place', () => {
    const old = { kind: 'workshop', w: 4.5, d: 4.5, h: 33 } as unknown as Building;
    expect(normalizeBuilding(old)).toMatchObject({ kind: 'service', size: 3 });
    const keep = { kind: 'page', size: 2, w: 5.5, d: 5.5 } as unknown as Building;
    expect(normalizeBuilding(keep)).toMatchObject({ kind: 'page', size: 2 });
    const w = { cities: [], buildings: [{ kind: 'hall', w: 2.5, d: 2.5 }, { kind: 'banana', w: 5.5, d: 5.5 }] } as unknown as World;
    expect(normalizeWorld(w).buildings.map((b) => [b.kind, b.size])).toEqual([['entry', 1], ['other', 4]]);
  });
  it('keeps heights calm: ordinary models at most 1.6 x their width, landmarks at most 2.2', () => {
    for (const k of KINDS) expect(KIND_TOP[k]).toBeLessThanOrEqual(LANDMARKS.includes(k) ? 2.2 : 1.6);
  });
  it('height follows the footprint, not a metric', () => {
    const a = { kind: 'service' as const, w: 4.5, d: 4.5 };
    expect(modelTop({ ...a })).toBeCloseTo(modelTop({ ...a }));
    expect(modelTop({ ...a, w: 2.5, d: 2.5 })).toBeLessThan(modelTop(a));
  });
});

describe('fixture worlds', () => {
  it('the invented shop contains every kind, with sizes matching the footprint (the house of a homestead)', () => {
    const w = buildFixtureWorld();
    expect(new Set(w.buildings.map((b) => b.kind))).toEqual(new Set(KINDS));
    for (const b of w.buildings) {
      // a homestead's footprint is its whole lot; the size class is the house's
      expect(b.size).toBe(sizeFromWidth(b.annexes.length ? b.house.w : b.w));
      expect(b.h).toBeUndefined();
    }
  });
  it('the catalogue shows every kind in two sizes', () => {
    const w = buildCatalogWorld();
    expect(w.buildings).toHaveLength(34);
    expect(w.areas.map((d) => d.name)).toContain('wozownia');
  });
  it('search finds buildings by kind name', () => {
    const idx = buildIndex(buildFixtureWorld());
    const hits = search(idx, 'kościół', 40);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((h) => h.type === 'building')).toBe(true);
    expect(search(idx, 'mlyn').length).toBeGreaterThan(0);
  });
});
