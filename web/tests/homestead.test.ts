import { describe, expect, it } from 'vitest';
import { annexOfChange, annexPlacement, annexSearchText, annexSummary, annexWords, bedCount, fallbackPlots, gardenBeds, MAX_BEDS, normalizeHomestead } from '../src/logic/homestead';
import { changeMarks } from '../src/logic/changes';
import { homesteadPlots } from '../src/data/fixtureHomesteads';
import { buildFixtureWorld } from '../src/data/fixtureWorld';
import { buildIndex, search } from '../src/logic/search';
import type { Annex, Building, Change, Rect } from '../src/types';

const inside = (r: Rect, o: Rect, eps = 1e-6) => r.x >= o.x - eps && r.z >= o.z - eps && r.x + r.w <= o.x + o.w + eps && r.z + r.d <= o.z + o.d + eps;
const overlap = (a: Rect, b: Rect) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 1e-6 && Math.min(a.z + a.d, b.z + b.d) - Math.max(a.z, b.z) > 1e-6;
const annex = (kind: Annex['kind'], extra: Partial<Annex> = {}): Annex => ({ kind, path: 'x/' + kind, nloc: 10, count: null, x: 0, z: 0, w: 1, d: 1, ...extra });

describe('homesteads: annexes to model plots', () => {
  const foot = { x: 0, z: 0, w: 5.5, d: 5.5 };
  it('lays the house at the north edge and every annex on its own plot inside the footprint', () => {
    const specs = (['stories', 'tests', 'styles', 'docs', 'index', 'fixtures'] as const).map((kind) => ({ kind, path: kind }));
    const { house, plots } = homesteadPlots(foot, 2.5, specs);
    expect(house.z).toBe(0);
    expect(house.x + house.w / 2).toBeCloseTo(2.75);
    for (const p of plots) { expect(inside(p, foot)).toBe(true); expect(overlap(p, house)).toBe(false); }
    for (let i = 0; i < plots.length; i++) for (let j = i + 1; j < plots.length; j++) expect(overlap(plots[i], plots[j])).toBe(false);
  });
  it('places the garden along its long side and the others in the middle of their plot, the signpost facing the street', () => {
    const house = { x: 1.5, z: 0, w: 2.5, d: 2.5 };
    const g = annexPlacement({ kind: 'stories', x: 0, z: 2.5, w: 3.4, d: 3 }, house);
    expect(g.ry).toBe(0);
    expect(g.sx).toBeGreaterThan(g.sz);
    const tall = annexPlacement({ kind: 'stories', x: 0, z: 0, w: 1.5, d: 4 }, house);
    expect(tall.ry).toBeCloseTo(Math.PI / 2);
    const t = annexPlacement({ kind: 'tests', x: 4, z: 0, w: 1.5, d: 2.5 }, house);
    expect([t.x, t.z]).toEqual([4.75, 1.25]);
    expect(t.ry).toBeCloseTo(Math.PI / 2);
    expect(annexPlacement({ kind: 'index', x: 0, z: 0, w: 1.5, d: 2.5 }, house).ry).toBeCloseTo(Math.PI);
  });
  it('plants one bed per story, at most eight, all inside the plot', () => {
    expect(bedCount({ count: null })).toBe(3);
    expect(bedCount({ count: 0 })).toBe(1);
    expect(bedCount({ count: 40 })).toBe(MAX_BEDS);
    for (const count of [1, 2, 4, 6, 8, 12]) {
      const plot = { x: 10, z: 5, w: 3.4, d: 3 };
      const beds = gardenBeds({ ...plot, count });
      expect(beds).toHaveLength(Math.min(count, 8));
      for (const b of beds) expect(inside(b, plot)).toBe(true);
      for (let i = 0; i < beds.length; i++) for (let j = i + 1; j < beds.length; j++) expect(overlap(beds[i], beds[j])).toBe(false);
    }
  });
  it('gives annexes without a plot the free ground south of the house, never the door side', () => {
    const { plots } = fallbackPlots(foot, { x: 1.5, z: 0, w: 2.5, d: 2.5 }, 2);
    for (const p of plots) { expect(p.z).toBeGreaterThanOrEqual(2.5); expect(inside(p, foot)).toBe(true); }
    // no free ground: the house gives up its southern third
    const full = fallbackPlots(foot, foot, 1);
    expect(full.house.d).toBeLessThan(5.5);
    expect(overlap(full.plots[0], full.house)).toBe(false);
  });
  it('normalizes: an old server gets house = footprint, no annexes, no preview; unknown kinds are dropped', () => {
    const old = normalizeHomestead({ x: 1, z: 2, w: 4, d: 4, hasTests: false } as unknown as Building);
    expect(old.house).toEqual({ x: 1, z: 2, w: 4, d: 4 });
    expect(old.annexes).toEqual([]);
    expect(old.preview).toBeNull();
    const b = normalizeHomestead({ x: 0, z: 0, w: 5.5, d: 5.5, hasTests: false, house: { x: 1.5, z: 0, w: 2.5, d: 2.5 },
      annexes: [{ kind: 'tests', path: 't', nloc: 9, count: 3 }, { kind: 'banner', path: 'b' }, { kind: 'stories', path: 's', count: 2, x: 0, z: 2.5, w: 9, d: 3 }],
      preview: { stories: [{ id: 'a--b' }, { name: 'no id' }] } } as unknown as Building);
    expect(b.annexes.map((a) => a.kind)).toEqual(['tests', 'stories']);
    expect(b.hasTests).toBe(true);
    for (const a of b.annexes) expect(inside(a, { x: 0, z: 0, w: 5.5, d: 5.5 })).toBe(true);
    expect(b.preview).toEqual({ stories: [{ id: 'a--b', name: 'a--b' }] });
  });
});

describe('homesteads: words, search and changes', () => {
  it('names the annexes in one line with Polish plurals, in the contract order', () => {
    expect(annexSummary([annex('tests', { count: 12 }), annex('stories', { count: 6 })])).toBe('ogródek: 6 historyjek · strażnica: 12 testów');
    expect(annexWords(annex('stories', { count: 1 }))).toBe('ogródek: 1 historyjka');
    expect(annexWords(annex('stories', { count: 3 }))).toBe('ogródek: 3 historyjki');
    expect(annexWords(annex('tests', { count: 22 }))).toBe('strażnica: 22 testy');
    expect(annexWords(annex('styles'))).toBe('farbiarnia: style');
    // two test files are one strażnica in words
    expect(annexSummary([annex('tests', { count: 2 }), annex('tests', { count: 3 })])).toBe('strażnica: 5 testów');
  });
  it('matches a change to its annex by the server\'s kind, else by path; the main file has none', () => {
    const b = { annexes: [annex('stories', { path: 'ui/Button.stories.tsx' }), annex('tests', { path: 'ui/Button.test.tsx' })] };
    const c = (path: string, a: Change['annex'] = null) => ({ path, annex: a, from: null });
    expect(annexOfChange(c('ui/Button.stories.tsx', 'stories'), b)?.kind).toBe('stories');
    expect(annexOfChange(c('ui/Button.test.tsx'), b)?.kind).toBe('tests');
    expect(annexOfChange(c('ui/Button.tsx'), b)).toBeNull();
    // a server that names the kind but sends another path (a second stories file)
    expect(annexOfChange(c('ui/Button.extra.stories.tsx', 'stories'), b)?.path).toBe('ui/Button.stories.tsx');
  });
  it('change marks carry the annex, so only the annex is tinted', () => {
    const b = { id: 'b1', annexes: [annex('stories', { path: 'ui/B.stories.tsx' })] } as unknown as Building;
    const ch = (path: string, annexKind: Change['annex']): Change => ({ path, buildingId: 'b1', status: 'modified', additions: 1, deletions: 0, shapeIds: [], from: null, site: null, annex: annexKind });
    const { marks } = changeMarks([ch('ui/B.stories.tsx', 'stories')], () => b);
    expect(marks[0].annex).toBe('stories');
    expect(changeMarks([ch('ui/B.tsx', null)], () => b).marks[0].annex).toBeNull();
  });
  it('the search finds a homestead by the path of an annex', () => {
    const w = buildFixtureWorld();
    const idx = buildIndex(w);
    const hits = search(idx, 'Button.stories');
    expect(hits[0]?.id).toBe('b-web-src-shared-ui-button-tsx');
    expect(annexSearchText(w.buildings.find((b) => b.id === 'b-web-src-shared-ui-button-tsx')!)).toContain('ogródek');
  });
  it('the fixture homesteads: every annex kind, plots inside the footprint, apart from the house', () => {
    const w = buildFixtureWorld();
    const homes = w.buildings.filter((b) => b.annexes.length);
    expect(new Set(homes.flatMap((b) => b.annexes.map((a) => a.kind)))).toEqual(new Set(['stories', 'tests', 'styles', 'fixtures', 'docs', 'index']));
    for (const b of homes) {
      expect(inside(b.house, b)).toBe(true);
      for (const a of b.annexes) { expect(inside(a, b)).toBe(true); expect(overlap(a, b.house)).toBe(false); }
    }
    expect(w.buildings.filter((b) => b.preview).length).toBe(2);
  });
});
