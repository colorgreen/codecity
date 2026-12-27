// Fixture answer to `GET .../streets` (the server's role in fixture mode): the imports of a building or estate (both
// directions), or every import carrying a shape, routed on the network and bundled per pair of estates.
import type { Building, Road, Street, StreetQuery, World } from '../types';
import { AreaTree } from '../logic/areas';
import { Graph } from './fixtureNetwork';
import { importPath } from './fixtureWorld';

export function fixtureStreets(w: World, graph: Graph, q: StreetQuery): Street[] {
  const tree = new AreaTree(w.areas, w.buildings);
  const byId = new Map(w.buildings.map((b) => [b.id, b]));
  let roads: Road[];
  let fixed: string | null = null;
  if ('buildingId' in q) { fixed = q.buildingId; roads = w.roads.filter((r) => r.from === fixed || r.to === fixed); }
  else if ('areaId' in q) {
    const inside = tree.subtree(q.areaId);
    roads = w.roads.filter((r) => inside.has(byId.get(r.from)?.areaId ?? '') !== inside.has(byId.get(r.to)?.areaId ?? ''));
  } else roads = w.roads.filter((r) => r.cargo.includes(q.shapeId));
  // one street per (estate, estate); the selected building stays itself, imports inside one estate are not bundled
  const groups = new Map<string, Road[]>();
  for (const r of roads) {
    const a = byId.get(r.from), b = byId.get(r.to);
    if (!a || !b) continue;
    const same = a.areaId === b.areaId;
    const k = same ? `${a.id}>${b.id}` : `${a.id === fixed ? a.id : a.areaId}>${b.id === fixed ? b.id : b.areaId}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const out: Street[] = [];
  for (const [k, list] of groups) {
    const froms = new Set(list.map((r) => r.from)), tos = new Set(list.map((r) => r.to));
    const fromB = froms.size === 1 ? byId.get(list[0].from)! : null, toB = tos.size === 1 ? byId.get(list[0].to)! : null;
    const fromArea = byId.get(list[0].from)!.areaId, toArea = byId.get(list[0].to)!.areaId;
    const anchor = (b: Building | null, areaId: string) => (b ? graph.find('door', b.id) : graph.find('entrance', areaId) ?? graph.find('door', list[0].from));
    let path;
    if (list.length === 1) path = importPath(graph, list[0]);
    else {
      const a = anchor(fromB, fromArea), b = anchor(toB, toArea);
      path = a && b ? graph.path(a, b, { through: (n) => n.kind !== 'gate' }) : null;
    }
    if (!path || path.points.length < 2) continue;
    const cargo = new Map<string, number>();
    for (const r of list) for (const s of r.cargo) cargo.set(s, (cargo.get(s) ?? 0) + 1);
    out.push({
      id: 'st:' + k, roadIds: list.map((r) => r.id), fromBuildingId: fromB?.id ?? null, toBuildingId: toB?.id ?? null,
      fromAreaId: fromArea, toAreaId: toArea, count: list.length,
      cargo: [...cargo].sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1)).slice(0, 12).map(([id]) => id),
      points: path.points, segments: path.segs,
    });
  }
  return out;
}
