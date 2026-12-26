// Data shapes as cargo: which shapes travel on a route or a street, what flows in and out of an estate, and which
// roads carry a given shape. Pure, no three.js.
import type { Road, Route, World } from '../types';
import type { AreaTree } from './areas';

/** Shapes carried on a route: the request out, the response back. */
export function routeShapes(r: Pick<Route, 'cargo'>): string[] {
  return [r.cargo?.request, r.cargo?.response].filter((x): x is string => !!x);
}

/** Roads (imports) touching a building, in both directions. */
export function roadsOfBuilding(roads: Road[], id: string): Road[] {
  return roads.filter((r) => r.from === id || r.to === id);
}

/** Roads crossing the border of an estate (exactly one end inside its subtree). */
export function roadsOfArea(roads: Road[], areaOf: (bid: string) => string | undefined, tree: AreaTree, areaId: string): Road[] {
  const inside = tree.subtree(areaId);
  return roads.filter((r) => inside.has(areaOf(r.from) ?? '') !== inside.has(areaOf(r.to) ?? ''));
}

/** A spoke of a shared building: the roads from one estate that uses it. */
export interface Spoke { areaId: string; roads: Road[]; cargo: string[] }

/** One spoke per estate in `usedBy`; the roads are the imports of the building from that estate (deepest area). */
export function spokes(roads: Road[], areaOf: (bid: string) => string | undefined, buildingId: string, usedBy: string[]): Spoke[] {
  return usedBy.map((areaId) => {
    const list = roads.filter((r) => r.to === buildingId && areaOf(r.from) === areaId);
    return { areaId, roads: list, cargo: [...new Set(list.flatMap((r) => r.cargo ?? []))] };
  });
}

export interface Flow { shapeId: string; count: number }
export interface AreaFlows { inbound: Flow[]; outbound: Flow[] }

/**
 * Shapes flowing into and out of an estate. Streets: an import from inside to outside brings the imported file's
 * shapes in; an import from outside brings ours out. Routes: a caller inside sends the request out and gets the
 * response in; a handler inside receives the request and sends the response out.
 */
export function areaFlows(world: Pick<World, 'roads' | 'routes'>, areaOf: (bid: string) => string | undefined, tree: AreaTree, areaId: string): AreaFlows {
  const inside = tree.subtree(areaId);
  const isIn = (bid: string) => inside.has(areaOf(bid) ?? '');
  const inb = new Map<string, number>(), outb = new Map<string, number>();
  const add = (m: Map<string, number>, id: string | null | undefined) => { if (id) m.set(id, (m.get(id) ?? 0) + 1); };
  for (const r of world.roads) {
    const a = isIn(r.from), b = isIn(r.to);
    if (a === b) continue;
    for (const s of r.cargo ?? []) add(a ? inb : outb, s);
  }
  for (const r of world.routes) {
    const a = isIn(r.fromBuildingId), b = isIn(r.toBuildingId);
    if (a === b) continue;
    if (a) { add(outb, r.cargo?.request); add(inb, r.cargo?.response); } else { add(inb, r.cargo?.request); add(outb, r.cargo?.response); }
  }
  const list = (m: Map<string, number>) => [...m].map(([shapeId, count]) => ({ shapeId, count })).sort((x, y) => y.count - x.count || (x.shapeId < y.shapeId ? -1 : 1));
  return { inbound: list(inb), outbound: list(outb) };
}

/** Every route and road carrying a shape. */
export function shapeTraffic(world: Pick<World, 'roads' | 'routes'>, shapeIds: Iterable<string>): { routes: string[]; roads: string[] } {
  const ids = new Set(shapeIds);
  if (!ids.size) return { routes: [], roads: [] };
  return {
    routes: world.routes.filter((r) => routeShapes(r).some((s) => ids.has(s))).map((r) => r.id),
    roads: world.roads.filter((r) => (r.cargo ?? []).some((s) => ids.has(s))).map((r) => r.id),
  };
}
