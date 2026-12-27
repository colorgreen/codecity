// One band per segment and kind, never wider than the road (docs/contract.md, "Two maps of one town", Drawing).
// The width cap is checked on the repo fixtures in the Plan, Ruch and PR views at the near and the widest far scale;
// with CODECITY_SNAPSHOTS=<dir> also on the real snapshots there (friday-world.json, ksef-world.json, f805.json,
// ksample.json), skipped otherwise.
import { describe, expect, it } from 'vitest';
import { buildFixtureWorld } from '../src/data/fixtureWorld';
import { coloursPlan } from '../src/data/fixturePlan';
import { normalizeTurn, normalizeWorld } from '../src/data/normalize';
import { laneBands, travel, widthPerSegment, type Band, type BandNet } from '../src/logic/bands';
import { drawnWidth, NetIndex, ROAD_SCALES } from '../src/logic/network';
import { planLines } from '../src/logic/planChanges';
import { linksFor } from '../src/logic/resources';
import { changeClusters, type ChangeMark } from '../src/logic/changes';
import { cartLanes, cartsOnLine } from '../src/app/ruch';
import { planBands, planItems, THIN_FILL } from '../src/scene/flows';
import { trafficBands } from '../src/scene/traffic';
import { planChangeBands } from '../src/scene/planChanges';
import { streetBands, type StreetItem } from '../src/scene/streets';
import type { PlanChanges, Segment, Turn, World } from '../src/types';

const EPS = 1e-6;
const SCALES = [1, ROAD_SCALES[ROAD_SCALES.length - 1]];

function roadWidthOf(w: World) {
  const deck = new Map(w.terrain.bridges.filter((b) => b.segmentId).map((b) => [b.segmentId!, b.width]));
  return (scale: number) => (s: Segment) => drawnWidth(s, scale, deck.get(s.id));
}

/** Every segment: the bands on it together are not wider than the road drawn there. */
function expectCapped(bands: Band[], net: NetIndex, road: (s: Segment) => number, what: string): void {
  for (const [seg, sum] of widthPerSegment(bands)) {
    const s = net.segs.get(seg)!;
    if (sum > road(s) + EPS) throw new Error(`${what}: segment ${seg} bands ${sum.toFixed(3)} m > road ${road(s).toFixed(3)} m`);
  }
  // one band per segment, kind and direction
  const keys = bands.map((b) => b.key);
  expect(new Set(keys).size, what).toBe(keys.length);
}

/** All three views of one town at every scale (plan: flows and resource uses; ruch: traffic; PR: plan changes; streets). */
function checkWorld(w: World, plan: PlanChanges | null, label: string): number {
  const net = new NetIndex(w.network);
  const widthAt = roadWidthOf(w);
  let checked = 0;
  for (const scale of SCALES) {
    const road = widthAt(scale);
    // every resource use at once (more than any one selection shows)
    const links = w.resources.flatMap((r) => linksFor([r], { resourceId: r.id }));
    const plan1 = planBands(planItems(w.flows, links), net, road, scale);
    expectCapped(plan1, net, road, `${label} plan @${scale}`);
    // a selected estate: its lanes get a thin line only
    const a = w.areas.find((x) => x.depth === 1) ?? w.areas[0];
    const rect = a.rect;
    const inside = planBands(planItems(w.flows, links), net, road, scale, rect);
    expectCapped(inside, net, road, `${label} plan inside @${scale}`);
    for (const [seg, sum] of widthPerSegment(inside)) {
      const s = net.segs.get(seg)!;
      const pts = net.pts(s);
      if (pts.every(([x, z]) => x >= rect.x && x <= rect.x + rect.w && z >= rect.z && z <= rect.z + rect.d)) expect(sum).toBeLessThanOrEqual(road(s) * THIN_FILL + EPS);
    }
    const ruch = trafficBands(w.traffic, net, road, scale);
    expectCapped(ruch, net, road, `${label} ruch @${scale}`);
    const streets: StreetItem[] = [
      ...w.flows.map((f) => ({ id: 's' + f.id, kind: 'flow' as const, points: f.points, segments: f.segments ?? [], roadIds: [], count: f.imports, cargo: [] })),
      ...w.traffic.map((t) => ({ id: 't' + t.id, kind: (t.kind === 'read' ? 'in' : 'out') as StreetItem['kind'], points: t.points, segments: t.segments, roadIds: [], count: t.count, cargo: t.cargo })),
    ];
    expectCapped(streetBands(streets, net, road, scale, null), net, road, `${label} streets @${scale}`);
    if (plan) expectCapped(planChangeBands(planLines(plan), net, road), net, road, `${label} PR @${scale}`);
    checked += plan1.length + ruch.length;
  }
  return checked;
}

describe('bands: one per segment and kind, capped by the road', () => {
  const w = buildFixtureWorld();

  it('keep every view of the fixtures inside the road at near and far zoom', () => {
    expect(checkWorld(w, coloursPlan(w), 'fixture')).toBeGreaterThan(0);
  });

  const dir = (globalThis as unknown as { process?: { env: Record<string, string | undefined> } }).process?.env.CODECITY_SNAPSHOTS;
  const snap = async (f: string): Promise<unknown> => {
    try { return ((await import(/* @vite-ignore */ `${dir}/${f}`)) as { default: unknown }).default; } catch { return null; }
  };
  it.skipIf(!dir)('keep every view of the real snapshots inside the road', async () => {
    for (const [world, turn] of [['friday-world.json', 'f805.json'], ['ksef-world.json', 'ksample.json']]) {
      const raw = (await snap(world)) as World | null;
      expect(raw, world).not.toBeNull();
      const t = (await snap(turn)) as Turn | null;
      const n = checkWorld(normalizeWorld(raw!), t ? normalizeTurn(t).plan : null, world);
      expect(n).toBeGreaterThan(0);
    }
  });

  it('sums the items of a segment into one band per direction and keeps the directions on their own side', () => {
    const net = new NetIndex(w.network);
    const s = [...net.segs.values()].find((x) => x.level === 'avenue')!;
    const [a, b] = net.ends(s);
    const fwd = { segments: [s.id], points: [[a.x, a.z], [b.x, b.z]] as [number, number][] };
    const back = { segments: [s.id], points: [[b.x, b.z], [a.x, a.z]] as [number, number][] };
    expect(travel(fwd, net)[0].dir).toBe(1);
    expect(travel(back, net)[0].dir).toBe(-1);
    const items = [
      { id: '1', kind: 'request', weight: 3, ...fwd }, { id: '2', kind: 'request', weight: 5, ...fwd },
      { id: '3', kind: 'response', weight: 2, ...back },
    ];
    const road = 4;
    const bands = laneBands(items, net as BandNet, { order: ['request', 'response'], roadWidth: () => road, want: () => 10 });
    expect(bands).toHaveLength(2);
    const req = bands.find((x) => x.kind === 'request')!;
    expect(req.weight).toBe(8);
    expect(req.ids.sort()).toEqual(['1', '2']);
    // both sides of the road, each band right of its travel
    for (const x of bands) expect(x.offset).toBeGreaterThan(0);
    expect(widthPerSegment(bands).get(s.id)!).toBeLessThanOrEqual(road + EPS);
    // alone, a solo band takes the whole road, centred
    const solo = laneBands([items[0]], net as BandNet, { order: ['request'], roadWidth: () => road, want: () => road, solo: true });
    expect(solo[0].offset).toBeCloseTo(0);
    expect(solo[0].width).toBeLessThanOrEqual(road + EPS);
    expect(solo[0].width).toBeGreaterThan(road * 0.8);
  });
});

describe('carts: bounded count', () => {
  const w = buildFixtureWorld();
  it('puts one to three carts on a line and never more than the cap', () => {
    expect(cartsOnLine(0)).toBe(1);
    expect(cartsOnLine(1e6)).toBe(3);
    for (const cap of [0, 5, 24, 40]) {
      const lanes = cartLanes(w.traffic, () => 'entity', null, () => null, cap);
      expect(lanes.reduce((n, l) => n + l.carts, 0)).toBeLessThanOrEqual(cap);
    }
    const all = cartLanes(w.traffic, () => 'entity', null, () => null, 1e6);
    expect(all.length).toBe(w.traffic.filter((t) => t.points.length >= 2).length);
  });
});

describe('change clusters', () => {
  const mark = (path: string, status: ChangeMark['status']) => ({ path, status }) as ChangeMark;
  const where: Record<string, { areaId: string; x: number; z: number }> = {
    a: { areaId: 'e1/x', x: 0, z: 0 }, b: { areaId: 'e1/y', x: 10, z: 0 }, c: { areaId: 'e1', x: 20, z: 6 }, d: { areaId: 'e2', x: 99, z: 99 },
  };
  const rect = { x: 0, z: 0, w: 30, d: 30 };
  it('groups the changes of an estate with their counts, leaving single changes alone', () => {
    const cl = changeClusters([mark('a', 'modified'), mark('b', 'added'), mark('c', 'added'), mark('d', 'deleted'), mark('zz', 'added')],
      (m) => where[m.path] ?? null, (id) => ({ id: id.split('/')[0], rect }));
    expect(cl).toHaveLength(1);
    expect(cl[0].areaId).toBe('e1');
    expect(cl[0].counts).toEqual({ modified: 1, added: 2, deleted: 0, renamed: 0 });
    expect(cl[0].x).toBeCloseTo(10);
    expect(cl[0].z).toBeCloseTo(2);
    expect(cl[0].points).toHaveLength(3);
  });
});
