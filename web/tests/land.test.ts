// Pure geometry of the v5 map: ribbons along polylines, points on curves (carts), coasts, moving estates, change
// colours, resources, and normalisation of old or partial payloads.
import { describe, expect, it } from 'vitest';
import { dashes, minTurnRadius, pointAtLength, polyLength, ribbon, ribbonEdges, roundCorners, subPath, type XZ } from '../src/logic/polyline';
import { inRing, isCcwFromAbove, offsetRing, rectGap, ringArea, roundedRect, riverSide } from '../src/logic/coast';
import { ghostShape, moveCheck, moveErrorText } from '../src/logic/move';
import { CHANGE_STYLE, changeBox, changeCounts, changeMarks, shownStatus } from '../src/logic/changes';
import { linkDirection, linkWidth, linksFor } from '../src/logic/resources';
import { normalizeChange, normalizeResource, normalizeWorld } from '../src/data/normalize';
import { buildFixtureWorld } from '../src/data/fixtureWorld';
import { FixtureSource, type KV } from '../src/data/fixtureSource';
import { COLOURS_PR, fixtureTurn } from '../src/data/fixtureTurn';
import { placeGreenery } from '../src/logic/greenery';
import type { Change, World } from '../src/types';

describe('polylines', () => {
  const L: XZ[] = [[0, 0], [10, 0], [10, 10]];
  it('a ribbon has two triangles per piece and mitred edges as long as the corner needs', () => {
    expect(ribbon(L, 2)).toHaveLength(12);
    const { left, right } = ribbonEdges(L, 2);
    // the mitre at the corner lies on the diagonal, sqrt(2) half-widths out
    expect(Math.hypot(right[1][0] - 10, right[1][1])).toBeCloseTo(Math.SQRT2);
    expect(Math.hypot(left[1][0] - 10, left[1][1])).toBeCloseTo(Math.SQRT2);
  });
  it('rounds corners into arcs with the wanted radius and keeps the ends', () => {
    const r = roundCorners([[0, 0], [40, 0], [40, 40]], 9);
    expect(r[0]).toEqual([0, 0]);
    expect(r[r.length - 1]).toEqual([40, 40]);
    expect(minTurnRadius(r)).toBeGreaterThan(7);
    expect(polyLength(r)).toBeLessThan(80);
  });
  it('finds points along a curve by arc length (carts ride polylines)', () => {
    const arc = roundCorners([[0, 0], [20, 0], [20, 20]], 8);
    const half = pointAtLength(arc, polyLength(arc) / 2);
    expect(half.x).toBeGreaterThan(10);
    expect(half.z).toBeLessThan(10);
    expect(Math.hypot(half.dx, half.dz)).toBeCloseTo(1);
    expect(pointAtLength(L, 15)).toMatchObject({ x: 10, z: 5, dx: 0, dz: 1 });
    expect(pointAtLength(L, 99)).toMatchObject({ x: 10, z: 10 });
    expect(polyLength(subPath(L, 5, 15))).toBeCloseTo(10);
  });
  it('dashes leave gaps', () => {
    expect(dashes([[0, 0], [20, 0]], 3, 2, 1).length).toBe(4 * 6);
  });
});

describe('coasts', () => {
  const sq: XZ[] = [[0, 0], [0, 10], [10, 10], [10, 0]];
  it('knows the orientation, inside and outward offsets', () => {
    expect(isCcwFromAbove(sq)).toBe(ringArea(sq) < 0);
    expect(inRing([5, 5], sq)).toBe(true);
    const out = offsetRing(sq, 2), inn = offsetRing(sq, -2);
    expect(inRing([11, 5], out)).toBe(true);
    expect(inRing([1, 5], inn)).toBe(false);
    expect(inRing([5, 5], offsetRing([...sq].reverse(), -2))).toBe(true);
  });
  it('rounded rectangles stay inside their rectangle; gaps between rectangles', () => {
    for (const [x, z] of roundedRect({ x: 0, z: 0, w: 20, d: 10 }, 4)) { expect(x).toBeGreaterThanOrEqual(-1e-9); expect(z).toBeLessThanOrEqual(10 + 1e-9); }
    expect(rectGap({ x: 0, z: 0, w: 10, d: 10 }, { x: 14, z: 0, w: 5, d: 5 })).toBe(4);
    expect(rectGap({ x: 0, z: 0, w: 10, d: 10 }, { x: 5, z: 5, w: 10, d: 10 })).toBe(0);
  });
  it('tells the banks of a river apart', () => {
    const river = { points: [[0, -50], [0, 50]] as XZ[] };
    expect(riverSide([-10, 0], river)).toBe(-riverSide([10, 0], river));
  });
});

describe('moving an estate', () => {
  const w = buildFixtureWorld();
  const app = w.areas.find((a) => a.id === 'a-c-api-root')!;
  it('allows open land on its bank and refuses overlaps, the other bank and a nested area outside its parent', () => {
    expect(moveCheck(w, app.id, -95, 30)).toEqual({ ok: true });
    const core = w.areas.find((a) => a.id === 'a-c-api-api-app-core')!;
    expect(moveCheck(w, app.id, core.rect.x, core.rect.z)).toMatchObject({ ok: false, code: 'overlap' });
    const web = w.cities.find((c) => c.id === 'c-web')!;
    expect(moveCheck(w, app.id, web.rect.x + 40, web.rect.z + 40)).toMatchObject({ ok: false });
    const nested = w.areas.find((a) => a.id === 'a-c-api-api-app-catalog-search')!;
    expect(moveCheck(w, nested.id, nested.rect.x + 500, nested.rect.z)).toMatchObject({ ok: false, code: 'outside' });
    expect(moveErrorText('overlap')).toContain('za blisko');
  });
  it('the ghost carries the area, its sub-areas and buildings, relative to its corner', () => {
    const g = ghostShape(w, 'a-c-api-api-app-catalog');
    expect(g.areas[0]).toMatchObject({ x: 0, z: 0, depth: 0 });
    expect(g.areas.length).toBe(2);
    expect(g.buildings.length).toBe(w.buildings.filter((b) => b.areaId.startsWith('a-c-api-api-app-catalog')).length);
  });
  it('the fixture source emulates the endpoint: moves, re-plans the island, refuses with 409 and moves back', async () => {
    const m = new Map<string, string>();
    const kv: KV = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
    const src = new FixtureSource(kv);
    await expect(src.moveArea('kramik', app.id, 0, 0)).rejects.toMatchObject({ code: 'overlap', status: 409 });
    const res = await src.moveArea('kramik', app.id, -95, 30);
    expect(res.previous).toEqual({ x: app.rect.x, z: app.rect.z });
    const after = await src.world('kramik');
    const moved = after.areas.find((a) => a.id === app.id)!;
    expect(moved).toMatchObject({ moved: true, rect: { x: -95, z: 30 } });
    for (const b of after.buildings.filter((x) => x.areaId === app.id)) expect(b.x).toBeLessThan(-60);
    await src.moveArea('kramik', app.id, res.previous.x, res.previous.z);
    expect((await src.world('kramik')).areas.find((a) => a.id === app.id)!.rect.x).toBe(app.rect.x);
  });
});

describe('change colours', () => {
  const ch = (p: Partial<Change>): Change => ({ path: 'a', buildingId: 'b1', status: 'modified', additions: 1, deletions: 0, shapeIds: [], from: null, site: null, ...p });
  const bs = new Map([['b1', { path: 'a', x: 0, z: 0, w: 4, d: 4 }], ['b2', { path: 'old', x: 50, z: 0, w: 4, d: 4 }]]);
  it('maps every status to a colour with an icon; unknown reads as modified', () => {
    expect(new Set(Object.values(CHANGE_STYLE).map((s) => s.color)).size).toBe(4);
    expect(new Set(Object.values(CHANGE_STYLE).map((s) => s.icon)).size).toBe(4);
    expect(shownStatus('unknown')).toBe('modified');
  });
  it('marks buildings, ghosts sites and draws a rename arrow from the old end to the new one', () => {
    const site = { x: 100, z: 0, w: 4, d: 4, areaId: 'x', cityId: 'c', kind: 'util' as const, size: 2 as const };
    const { marks, arrows } = changeMarks([ch({}), ch({ path: 'n', buildingId: null, status: 'added', site }),
      ch({ path: 'new', buildingId: 'b2', status: 'renamed', from: 'old', site }), ch({ path: 'gone', buildingId: null, status: 'deleted' })], (id) => bs.get(id));
    expect(marks.map((m) => m.status)).toEqual(['modified', 'added', 'renamed']);
    expect(marks[1]).toMatchObject({ buildingId: null, ghost: site });
    expect(arrows).toEqual([{ from: [52, 2], to: [102, 2], path: 'new' }]);
    expect(changeCounts([ch({}), ch({ path: 'z', status: 'deleted' }), ch({ path: 'z', status: 'added' })])).toEqual({ modified: 1, added: 1, deleted: 0, renamed: 0 });
  });
  it('the sample turn shows all four colours, ghosts on free lots and a rename across areas', () => {
    const w = buildFixtureWorld();
    const t = fixtureTurn(COLOURS_PR, w)!;
    const all = t.steps.flatMap((s) => s.changes);
    expect(new Set(all.map((c) => c.status))).toEqual(new Set(['modified', 'added', 'deleted', 'renamed']));
    const sites = all.filter((c) => c.site).map((c) => c.site!);
    expect(sites.length).toBeGreaterThanOrEqual(4);
    for (const s of sites) for (const b of w.buildings) expect(rectGap(s, b)).toBeGreaterThanOrEqual(2.5);
    expect(all.some((c) => c.status === 'renamed' && c.site && c.from)).toBe(true);
  });
  it('normalises old changes without from and site', () => {
    expect(normalizeChange({ path: 'x', status: 'weird' })).toMatchObject({ status: 'unknown', from: null, site: null, shapeIds: [] });
  });
});

describe('whole PR', () => {
  it('frames every change of the PR (buildings and sites), or one step', () => {
    const w = buildFixtureWorld();
    const t = fixtureTurn(COLOURS_PR, w)!;
    const b = (id: string) => w.buildings.find((x) => x.id === id);
    const all = changeBox(t, b)!, first = changeBox(t, b, 0)!;
    for (const st of t.steps) for (const c of st.changes) {
      const r = (c.buildingId ? b(c.buildingId) : undefined) ?? c.site;
      if (!r) continue;
      expect(r.x).toBeGreaterThanOrEqual(all[0]); expect(r.z).toBeGreaterThanOrEqual(all[1]);
      expect(r.x + r.w).toBeLessThanOrEqual(all[2]); expect(r.z + r.d).toBeLessThanOrEqual(all[3]);
    }
    expect(first[2] - first[0]).toBeLessThanOrEqual(all[2] - all[0]);
    expect(changeBox({ ...t, steps: [] }, b)).toBeNull();
  });
});

describe('resources', () => {
  const w = buildFixtureWorld();
  it('the fixture has a mine with entities, a quarry, a named harbour and a bypass link, all routed on the network', () => {
    const kinds = w.resources.map((r) => r.kind);
    for (const k of ['database', 'files', 'external']) expect(kinds).toContain(k);
    expect(w.resources.find((r) => r.kind === 'database')!.shapes.length).toBeGreaterThan(3);
    expect(w.resources.find((r) => r.kind === 'external')!.name).toBe('PayU');
    expect(w.resources.some((r) => r.links.some((l) => l.flags.includes('bypass')))).toBe(true);
    const segs = new Set(w.network.segments.map((s) => s.id));
    for (const r of w.resources) {
      expect(w.network.nodes.some((n) => n.kind === 'resource' && n.refId === r.id)).toBe(true);
      for (const l of r.links) { expect(l.segments.length).toBeGreaterThan(0); for (const s of l.segments) expect(segs.has(s)).toBe(true); }
      for (const a of w.areas.filter((x) => !x.parentId)) expect(rectGap(r, a.rect), r.id).toBeGreaterThanOrEqual(14 - 1e-6);
    }
  });
  it('selection picks the links; width and direction follow reads and writes', () => {
    const db = w.resources.find((r) => r.kind === 'database')!;
    expect(linksFor(w.resources, { resourceId: db.id })).toHaveLength(db.links.length);
    expect(linksFor(w.resources, { topAreaId: db.links[0].areaId }).length).toBeGreaterThanOrEqual(1);
    expect(linksFor(w.resources, {})).toEqual([]);
    expect(linkWidth({ reads: 10, writes: 10, buildings: 5 })).toBeGreaterThan(linkWidth({ reads: 1, writes: 0, buildings: 1 }));
    expect(linkDirection({ reads: 1, writes: 3 })).toBe('in');
  });
  it('normalises a world without resources and drops broken ones', () => {
    const bare = normalizeWorld({ cities: [], areas: [], buildings: [], gates: [], routes: [], roads: [], smells: [] } as unknown as World);
    expect(bare.resources).toEqual([]);
    expect(bare.terrain.bridges).toEqual([]);
    expect(normalizeResource({ id: 'x' })).toBeNull();
    expect(normalizeResource({ id: 'x', x: 1, z: 2, kind: 'mine', readers: ['a'], links: [{ areaId: 'q', flags: ['bypass', 'odd'] }] }))
      .toMatchObject({ kind: 'external', name: 'System zewnętrzny', users: ['a'], links: [{ flags: ['bypass'], points: [] }] });
  });
});

describe('greenery', () => {
  it('grows only on land, never on a road or a lot, and the same on every load', () => {
    const w = buildFixtureWorld();
    const roads = w.network.segments.map((s) => ({ points: s.points, width: 3 }));
    const g1 = placeGreenery({ islands: w.terrain.islands, areas: w.areas, buildings: w.buildings, roads, river: w.terrain.river });
    const g2 = placeGreenery({ islands: w.terrain.islands, areas: w.areas, buildings: w.buildings, roads, river: w.terrain.river });
    expect(g1).toEqual(g2);
    expect(g1.trees.length).toBeGreaterThan(50);
    for (const t of g1.trees) expect(w.terrain.islands.some((i) => inRing([t.x, t.z], i.outline))).toBe(true);
    for (const p of [...g1.trees, ...g1.bushes]) for (const b of w.buildings) expect(p.x > b.x && p.x < b.x + b.w && p.z > b.z && p.z < b.z + b.d).toBe(false);
  });
});
