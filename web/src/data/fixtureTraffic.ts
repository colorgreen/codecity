// Traffic of the sample town, derived from its routes and resource links the way the server derives it from the code:
// one request (caller's estate → over the bridge → handler's estate) and one response back per pair of estates and
// bridge, and per estate using a resource a write (estate → resource) and a read (resource → estate) carrying the
// entities that estate writes and reads. `count` is the number of places in the code, never volume.
import type { Traffic, World } from '../types';

type W = Pick<World, 'areas' | 'buildings' | 'gates' | 'routes' | 'resources' | 'shapes' | 'cities'>;

export function fixtureTraffic(w: W): Traffic[] {
  const parent = new Map(w.areas.map((a) => [a.id, a.parentId]));
  const top = (areaId: string): string => { let a = areaId; for (let i = 0; i < 20 && parent.get(a); i++) a = parent.get(a)!; return a; };
  const bArea = new Map(w.buildings.map((b) => [b.id, b]));
  const topOfB = (bid: string) => { const b = bArea.get(bid); return b ? top(b.areaId) : null; };
  const cityOfArea = new Map(w.areas.map((a) => [a.id, a.cityId]));
  const out: Traffic[] = [];
  // requests and responses, one pair per (caller estate, handler estate, bridge)
  const groups = new Map<string, { from: string; to: string; bridgeId: string | null; routes: World['routes'] }>();
  for (const r of w.routes) {
    const from = topOfB(r.fromBuildingId), to = topOfB(r.toBuildingId);
    if (!from || !to || r.points.length < 2) continue;
    const bridgeId = w.gates.find((g) => g.id === r.gateId)?.bridgeId ?? null;
    const key = `${from}|${to}|${bridgeId}`;
    if (!groups.has(key)) groups.set(key, { from, to, bridgeId, routes: [] });
    groups.get(key)!.routes.push(r);
  }
  let k = 0;
  for (const g of groups.values()) {
    const lead = [...g.routes].sort((a, b) => b.points.length - a.points.length)[0];
    const req = [...new Set(g.routes.map((r) => r.cargo?.request).filter((x): x is string => !!x))];
    const res = [...new Set(g.routes.map((r) => r.cargo?.response).filter((x): x is string => !!x))];
    const fc = cityOfArea.get(g.from) ?? '', tc = cityOfArea.get(g.to) ?? '';
    k++;
    out.push({ id: `t-req-${k}`, kind: 'request', fromAreaId: g.from, toAreaId: g.to, resourceId: null, bridgeId: g.bridgeId, fromCityId: fc, toCityId: tc,
      count: g.routes.length, cargo: req, points: lead.points, segments: lead.segments, measured: null });
    out.push({ id: `t-res-${k}`, kind: 'response', fromAreaId: g.to, toAreaId: g.from, resourceId: null, bridgeId: g.bridgeId, fromCityId: tc, toCityId: fc,
      count: g.routes.length, cargo: res, points: [...lead.points].reverse(), segments: [...lead.segments].reverse(), measured: null });
  }
  // writes into and reads out of the resources, with the entities each estate writes and reads
  const inArea = (bid: string, areaId: string) => topOfB(bid) === areaId;
  for (const r of w.resources) {
    for (const l of r.links) {
      if (l.points.length < 2) continue;
      const ents = r.kind === 'database' ? w.shapes.filter((s) => s.kind === 'entity' && r.shapes.includes(s.id)) : [];
      const wrote = ents.filter((s) => s.writers.some((b) => inArea(b, l.areaId))).map((s) => s.id);
      const read = ents.filter((s) => s.readers.some((b) => inArea(b, l.areaId))).map((s) => s.id);
      const city = cityOfArea.get(l.areaId) ?? r.cityId;
      if (l.writes > 0 || wrote.length) out.push({ id: `t-w-${r.id}-${l.areaId}`, kind: 'write', fromAreaId: l.areaId, toAreaId: null, resourceId: r.id, bridgeId: null,
        fromCityId: city, toCityId: r.cityId, count: Math.max(l.writes, wrote.length), cargo: wrote, points: [...l.points].reverse(), segments: [...l.segments].reverse(), measured: null });
      if (l.reads > 0 || read.length) out.push({ id: `t-r-${r.id}-${l.areaId}`, kind: 'read', fromAreaId: null, toAreaId: l.areaId, resourceId: r.id, bridgeId: null,
        fromCityId: r.cityId, toCityId: city, count: Math.max(l.reads, read.length), cargo: read, points: l.points, segments: l.segments, measured: null });
    }
  }
  return out;
}
