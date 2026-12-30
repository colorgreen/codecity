// The dependencies of a file that has no building yet (a new file of a PR, drawn as a ghost on its provisional lot).
// The server routes streets only between buildings of today's town, so for a ghost the client does it: every ghost gets
// a door and a drive to the nearest road (added to a copy of the network), and its imports and importers (from the
// change's detail) are routed from there over the same roads as any other street. The same network carries the lines of
// a PR's plan changes on from an estate's entrance to the doors of the files behind them. Pure.
import type { ChangeDetail, ChangeSite, Network, NetNode, PlanChanges, Segment, Turn } from '../types';
import { doorNodes, netRoutesFrom } from './netPath';
import { planLines, type PlanLine } from './planChanges';
import type { XZ } from './polyline';

export interface GhostLot { path: string; site: ChangeSite }
/** What the door of a ghost stands for in the network (`NetNode.refId`). */
export const ghostRef = (path: string): string => 'ghost:' + path;

/** The new files of a turn that stand as ghosts (the latest change of a path wins). */
export function ghostLots(turn: Pick<Turn, 'steps'>): GhostLot[] {
  const latest = new Map<string, GhostLot | null>();
  for (const s of turn.steps) for (const c of s.changes) latest.set(c.path, !c.buildingId && c.site ? { path: c.path, site: c.site } : null);
  return [...latest.values()].filter((l): l is GhostLot => !!l);
}

const dist = (a: XZ, b: XZ): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** The point of a line nearest to `p`: how far along the line it lies and how far from `p`. */
function nearestOn(line: XZ[], p: XZ): { at: XZ; along: number; d: number } {
  let best = { at: line[0], along: 0, d: dist(line[0], p) }, run = 0;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i], l = dist(a, b);
    if (l > 1e-9) {
      const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / (l * l)));
      const at: XZ = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], d = dist(at, p);
      if (d < best.d) best = { at, along: run + l * t, d };
    }
    run += l;
  }
  return best;
}

const lengthOf = (line: XZ[]): number => line.reduce((s, p, i) => (i ? s + dist(line[i - 1], p) : 0), 0);

/** The part of a line between two distances along it. */
function cut(line: XZ[], from: number, to: number): XZ[] {
  const out: XZ[] = [];
  const add = (p: XZ) => { const l = out[out.length - 1]; if (!l || dist(l, p) > 1e-6) out.push(p); };
  let run = 0;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i], l = dist(a, b);
    const s0 = Math.max(from, run), s1 = Math.min(to, run + l);
    if (l > 1e-9 && s1 >= s0) for (const s of [s0, s1]) add([a[0] + (b[0] - a[0]) * (s - run) / l, a[1] + (b[1] - a[1]) * (s - run) / l]);
    run += l;
  }
  return out;
}

/** Does the line from `a` to `b` run through the inside of a rectangle? */
function crosses(a: XZ, b: XZ, r: Lot): boolean {
  const e = 0.05, lo = [r.x + e, r.z + e], hi = [r.x + r.w - e, r.z + r.d - e];
  let t0 = 0, t1 = 1;
  for (const k of [0, 1] as const) {
    const v = b[k] - a[k];
    if (Math.abs(v) < 1e-9) { if (a[k] <= lo[k] || a[k] >= hi[k]) return false; continue; }
    const p = (lo[k] - a[k]) / v, q = (hi[k] - a[k]) / v;
    t0 = Math.max(t0, Math.min(p, q)); t1 = Math.min(t1, Math.max(p, q));
  }
  return t0 < t1;
}
type Lot = Pick<ChangeSite, 'x' | 'z' | 'w' | 'd'>;
/** A road of another estate, or one outside, is taken only when it is this many times nearer than the ghost's own lanes. */
const OWN_LANE = 3;

/**
 * The network with a door and a drive for every ghost. A drive goes to the nearest lane of the ghost's own estate
 * (another road only when that is far off) and round no corner: a road behind a building of `town` is passed over. The road a drive meets keeps its segment (lines that ride it
 * still find it) and gets its pieces beside it, so a path can turn off at the drive. The network itself when there is no ghost.
 */
export function ghostNetwork(net: Network, lots: GhostLot[], town: Lot[] = []): Network {
  const roads = net.segments.filter((s) => (s.level === 'lane' || s.level === 'avenue') && s.points.length >= 2);
  if (!lots.length || !roads.length) return net;
  const nodes: NetNode[] = [...net.nodes], segments: Segment[] = [...net.segments];
  const cuts = new Map<Segment, { along: number; node: string }[]>();
  for (const { path, site } of lots) {
    const mid: XZ = [site.x + site.w / 2, site.z + site.d / 2];
    const ways = roads.map((s) => ({ s, near: nearestOn(s.points, mid) }))
      .map((w) => ({ ...w, cost: w.near.d * (w.s.level === 'lane' && w.s.areaId === site.areaId ? 1 : OWN_LANE) }))
      .sort((a, b) => a.cost - b.cost);
    const others = [...town, ...lots.filter((l) => l.path !== path).map((l) => l.site)];
    const { s: road, near } = ways.find((w) => !others.some((r) => crosses(mid, w.near.at, r))) ?? ways[0];
    // the door: where the lot is nearest to the road (its middle when the road touches the lot)
    let door: XZ = [Math.max(site.x, Math.min(site.x + site.w, near.at[0])), Math.max(site.z, Math.min(site.z + site.d, near.at[1]))];
    if (dist(door, near.at) < 0.3) door = mid;
    const ref = ghostRef(path), turnOff = 'turn-' + ref;
    nodes.push({ id: 'door-' + ref, x: door[0], z: door[1], kind: 'door', cityId: site.cityId, refId: ref },
      { id: turnOff, x: near.at[0], z: near.at[1], kind: 'junction', cityId: site.cityId, refId: null });
    segments.push({ id: 'drive-' + ref, a: turnOff, b: 'door-' + ref, level: 'drive', cityId: site.cityId, points: [near.at, door], routes: 0, imports: 0,
      ...(road.areaId !== undefined ? { areaId: road.areaId } : {}) });   // its area, so that its paths may leave it (netPath.ts, areaRule)
    const l = cuts.get(road);
    if (l) l.push({ along: near.along, node: turnOff }); else cuts.set(road, [{ along: near.along, node: turnOff }]);
  }
  for (const [s, list] of cuts) {
    const stops = [{ along: 0, node: s.a }, ...list.sort((p, q) => p.along - q.along), { along: lengthOf(s.points), node: s.b }];
    for (let i = 1; i < stops.length; i++) {
      const p = stops[i - 1], q = stops[i], pts = cut(s.points, p.along, q.along);
      // a turn-off right at the end of the road (or two at one spot): joined by a piece without length
      const points: XZ[] = pts.length >= 2 ? pts : [pts[0] ?? s.points[0], pts[0] ?? s.points[0]];
      segments.push({ ...s, id: `${s.id}/${i}`, a: p.node, b: q.node, points });
    }
  }
  return { ...net, nodes, segments };
}

/** A street of a ghost: one import, from door to door. */
export interface GhostStreet { id: string; kind: 'out' | 'in'; points: XZ[]; segments: string[]; roadIds: string[]; count: number; cargo: string[]; far: string }

/** The streets of a new file: "Zależy od" (its imports) and "Używają go" (the files that import it after the PR). */
export function ghostStreets(net: Network, d: Pick<ChangeDetail, 'path' | 'imports' | 'usedBy'>): GhostStreet[] {
  const doors = doorNodes(net), from = doors.get(ghostRef(d.path));
  if (!from) return [];
  const ends = new Map<string, { kind: 'out' | 'in'; far: string; door: string }>();
  const add = (kind: 'out' | 'in', x: { path: string; buildingId: string | null }) => {
    const far = x.buildingId ?? ghostRef(x.path), door = doors.get(far);
    if (door && door !== from) ends.set(kind + far, { kind, far, door });
  };
  for (const i of d.imports) if (i.status === 'added') add('out', i);
  for (const u of d.usedBy) add('in', u);
  const routes = netRoutesFrom(net, from, [...ends.values()].map((e) => e.door));
  const out: GhostStreet[] = [];
  for (const { kind, far, door } of ends.values()) {
    const r = routes.get(door);
    if (!r) continue;
    out.push({ id: `gs:${d.path}:${kind}:${far}`, kind, points: kind === 'out' ? r.points : [...r.points].reverse(),
      segments: kind === 'out' ? r.segments : [...r.segments].reverse(), roadIds: [], count: 1, cargo: [], far });
  }
  return out;
}

type Routes = ReturnType<typeof netRoutesFrom>;
const tailCache = new WeakMap<Network, Map<string, Routes>>();
/** `netRoutesFrom` into the estate of an entrance, remembered per network: the plan's lines are asked for on every redraw. */
function tailRoutes(net: Network, node: string, want: string[]): Routes {
  let m = tailCache.get(net);
  if (!m) tailCache.set(net, m = new Map());
  const k = node + '|' + want.join();
  let r = m.get(k);
  if (!r) m.set(k, r = netRoutesFrom(net, node, want, true));
  return r;
}

/**
 * The lines of a PR's plan with their way on inside both estates: a dependency runs between two entrances, so its
 * colour stopped where the road enters an estate. For the imports behind the change (`examples`) it goes on from the
 * door of the importing file to the first entrance and from the last one to the door of the imported file.
 */
export function planLinesToDoors(plan: PlanChanges | null, net: Network, buildingOf: (path: string) => string | undefined): PlanLine[] {
  const lines = planLines(plan);
  if (!plan || !lines.length) return lines;
  const doors = doorNodes(net), at = new Map<string, string>();
  const key = (p: XZ) => `${p[0].toFixed(2)},${p[1].toFixed(2)}`;
  for (const n of net.nodes) if (n.kind !== 'door' && !at.has(key([n.x, n.z]))) at.set(key([n.x, n.z]), n.id);
  const doorOf = (path: string) => doors.get(buildingOf(path) ?? ghostRef(path));
  return lines.map((l) => {
    if (l.kind !== 'dependency') return l;
    const ex = plan.dependencies[Number(l.key.slice(1))]?.examples ?? [];
    const tails: { points: XZ[]; segments: string[] }[] = [];
    for (const start of [true, false]) {
      const node = at.get(key(start ? l.points[0] : l.points[l.points.length - 1]));
      if (!node) continue;
      const want = ex.map((e) => doorOf(start ? e.from : e.to)).filter((d): d is string => !!d);
      for (const r of tailRoutes(net, node, want).values()) {
        tails.push(start ? { points: [...r.points].reverse(), segments: [...r.segments].reverse() } : r);
      }
    }
    return tails.length ? { ...l, tails } : l;
  });
}
