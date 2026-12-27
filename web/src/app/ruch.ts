// What the "Ruch" map shows for the app state: which traffic lines stand out (the selected line, the lineage of a
// selected entity, the lines of a resource, an estate or a bridge), the carts that drive them one way in the colour of
// their kind, and the ground tint of the producers and consumers of an entity.
import type { App } from './app';
import type { Traffic } from '../types';
import type { Traffic as Lane } from '../scene/carts';
import type { TrafficState } from '../scene/traffic';
import { TRAFFIC_STYLE, cartsFor, lineageIds, lineageOf, type Lineage } from '../logic/traffic';

/** At most this many carts drive when nothing is selected (the whole map in motion stays calm). */
const AMBIENT_CARTS = 160;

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

/** Carts on the traffic lines: one way each, tinted by kind, carrying the line's first data shape. */
export function trafficLanes(app: App, focus: Set<string> | null, side: (id: string) => number): Lane[] {
  const idx = app.idx!, lanes: Lane[] = [];
  const kindOf = (id: string | undefined) => (id ? idx.shapes.get(id)?.kind ?? null : null);
  const lines = app.world!.traffic.filter((t) => t.points.length >= 2 && (!focus || focus.has(t.id)));
  let budget = focus ? Infinity : AMBIENT_CARTS;
  for (const t of [...lines].sort((a, b) => b.count - a.count)) {
    const n = Math.min(budget, cartsFor(t.count) + (focus ? 1 : 0));
    if (n <= 0) break;
    budget -= n;
    const load = kindOf(t.cargo[0]);
    lanes.push({ owner: { type: 'traffic', id: t.id }, points: t.points, out: load, back: load, carts: n, oneWay: true, tint: TRAFFIC_STYLE[t.kind].color, side: side(t.id) });
  }
  return lanes;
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
