// What the "Ruch" map shows for the app state: which traffic lines stand out (the selected line, the lineage of a
// selected entity, the lines of a resource, an estate or a bridge), the carts that drive them one way in the colour of
// their kind, and the ground tint of the producers and consumers of an entity.
import type { App } from './app';
import type { Traffic } from '../types';
import type { Traffic as Lane } from '../scene/carts';
import type { TrafficState } from '../scene/traffic';
import { TRAFFIC_STYLE, lineageIds, lineageOf, type Lineage } from '../logic/traffic';

/** At most this many carts drive when nothing is selected: only on the busiest lines (the trunks), so the map stays calm. */
export const AMBIENT_CARTS = 40;
/** On a phone fewer. */
export const AMBIENT_CARTS_SMALL = 24;
/** At most this many carts on the lines of a selection. */
export const FOCUS_CARTS = 90;

/** Carts on one line: one to three by the log of its places in the code (a hint of how often, not volume). */
export const cartsOnLine = (count: number): number => Math.max(1, Math.min(3, Math.round(Math.log2(1 + Math.max(0, count)) / 1.5)));

/** The lineage of the selected data shape, in Ruch only (null otherwise). */
export function selectedLineage(app: App): Lineage | null {
  const s = app.sel;
  if (app.shown !== 'ruch' || s?.t !== 'sh') return null;
  return lineageOf(app.world!.traffic, s.id);
}

/** Lines that stand out for the selection (null: nothing selected that concerns traffic, every line is normal). */
export function trafficFocus(app: App): Set<string> | null {
  const s = app.sel, idx = app.idx!, traffic = app.world!.traffic;
  if (!s) return null;
  const ids = (list: Traffic[]) => new Set(list.map((t) => t.id));
  const related = (sel: string) => (a: string | null) => !!a && (idx.tree.contains(sel, a) || idx.tree.contains(a, sel));
  switch (s.t) {
    case 'tr': return new Set([s.id]);
    case 'sh': return lineageIds(lineageOf(traffic, s.id));
    case 'rs': return ids(traffic.filter((t) => t.resourceId === s.id));
    case 'br': return ids(traffic.filter((t) => t.bridgeId === s.id));
    case 'g': { const b = idx.gates.get(s.id)?.bridgeId; return ids(traffic.filter((t) => !!b && t.bridgeId === b)); }
    case 'ep': { const b = idx.endpoints.get(s.id)?.gate.bridgeId; return ids(traffic.filter((t) => !!b && t.bridgeId === b)); }
    case 'a': { const r = related(s.id); return ids(traffic.filter((t) => r(t.fromAreaId) || r(t.toAreaId))); }
    case 'b': {
      const a = idx.areaOf(s.id);
      if (!a) return new Set();
      return ids(traffic.filter((t) => [t.fromAreaId, t.toAreaId].some((x) => !!x && idx.tree.contains(x, a))));
    }
    default: return new Set();
  }
}

/** Style of each traffic line: highlighted lines on, the rest dimmed; everything normal without a selection. */
export function trafficStyle(app: App): { state: (t: Traffic) => TrafficState; selected: string | null; focus: Set<string> | null } {
  const focus = trafficFocus(app);
  const selected = app.sel?.t === 'tr' ? app.sel.id : null;
  return { state: (t) => (!focus ? 'normal' : focus.has(t.id) ? 'on' : 'dim'), selected, focus };
}

/**
 * Carts on the traffic lines: one way each along the lane of their kind (`laneOf`), tinted by kind, carrying the
 * line's first data shape. Bounded: without a selection only the busiest lines drive (the trunks), with one only its
 * lines, each by the log of its places in the code, and a global cap either way.
 */
export function cartLanes(traffic: Traffic[], kindOf: (shapeId: string | undefined) => Lane['out'], focus: Set<string> | null,
  laneOf: (id: string) => [number, number][] | null, cap: number): Lane[] {
  const lanes: Lane[] = [];
  const lines = traffic.filter((t) => t.points.length >= 2 && (!focus || focus.has(t.id)));
  let budget = cap;
  for (const t of [...lines].sort((a, b) => b.count - a.count || (a.id < b.id ? -1 : 1))) {
    const n = Math.min(budget, cartsOnLine(t.count) + (focus ? 1 : 0));
    if (n <= 0) break;
    budget -= n;
    const load = kindOf(t.cargo[0]);
    lanes.push({ owner: { type: 'traffic', id: t.id }, points: laneOf(t.id) ?? t.points, out: load, back: load, carts: n, oneWay: true, tint: TRAFFIC_STYLE[t.kind].color, side: 0 });
  }
  return lanes;
}

export function trafficLanes(app: App, focus: Set<string> | null, laneOf: (id: string) => [number, number][] | null): Lane[] {
  const idx = app.idx!;
  const kindOf = (id: string | undefined) => (id ? idx.shapes.get(id)?.kind ?? null : null);
  return cartLanes(app.world!.traffic, kindOf, focus, laneOf, focus ? FOCUS_CARTS : app.compact ? AMBIENT_CARTS_SMALL : AMBIENT_CARTS);
}

/** Ground tint of an entity's lineage: producers orange, consumers blue, both violet. */
export function lineageTint(app: App, l: Lineage): (a: { id: string }) => { color: number; mix: number } | null {
  const idx = app.idx!;
  const inAny = (list: string[], id: string) => list.some((x) => idx.tree.contains(x, id));
  return (a) => {
    const w = inAny(l.writers, a.id), r = inAny(l.readers, a.id);
    return w && r ? { color: 0x8a5cc8, mix: 0.45 } : w ? { color: TRAFFIC_STYLE.write.color, mix: 0.45 } : r ? { color: TRAFFIC_STYLE.read.color, mix: 0.45 } : { color: 0xa8a49a, mix: 0.35 };
  };
}
