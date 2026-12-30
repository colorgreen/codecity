// Fixture flows (the server's role in fixture mode): imports and calls aggregated between top-level areas (districts),
// routed on avenues, bridges and the ferry, with the architecture flags; and `tangle` smells for estates that import each other.
import type { Area, Building, Flow, FlowFlag, Road, Route, Segment, Smell } from '../types';
import type { Graph } from './fixtureNetwork';
import { joinPaths } from './fixtureNetwork';

const major = (s: Segment) => s.level === 'avenue' || s.level === 'bridge' || s.level === 'ferry';

interface Agg {
  from: string; to: string; fromCity: string; toCity: string; imports: number; calls: number;
  cargo: Map<string, number>; gates: Map<string, number>; upward: boolean; wiring: number;
}

export function buildFlows(w: { areas: Area[]; buildings: Building[]; roads: Road[]; routes: Route[]; graph: Graph; byId: Map<string, Building> }): Flow[] {
  const area = new Map(w.areas.map((a) => [a.id, a]));
  const top = (areaId: string): Area => { let a = area.get(areaId)!; while (a.parentId) a = area.get(a.parentId)!; return a; };
  const aggs = new Map<string, Agg>();
  const agg = (fromB: Building, toB: Building): Agg | null => {
    const f = top(fromB.areaId), t = top(toB.areaId);
    if (f.id === t.id) return null;
    const k = f.id + '>' + t.id;
    let g = aggs.get(k);
    if (!g) aggs.set(k, (g = { from: f.id, to: t.id, fromCity: f.cityId, toCity: t.cityId, imports: 0, calls: 0, cargo: new Map(), gates: new Map(), upward: false, wiring: 0 }));
    return g;
  };
  const addCargo = (g: Agg, ids: (string | null)[]) => { for (const s of ids) if (s) g.cargo.set(s, (g.cargo.get(s) ?? 0) + 1); };
  for (const r of w.routes) {
    const g = agg(w.byId.get(r.fromBuildingId)!, w.byId.get(r.toBuildingId)!);
    if (!g) continue;
    g.calls++;
    g.gates.set(r.gateId, (g.gates.get(r.gateId) ?? 0) + 1);
    addCargo(g, [r.cargo.request, r.cargo.response]);
  }
  for (const r of w.roads) {
    const a = w.byId.get(r.from)!, b = w.byId.get(r.to)!;
    const g = agg(a, b);
    if (!g) continue;
    g.imports++;
    if (a.kind === 'entry') g.wiring++;
    addCargo(g, r.cargo);
    // a lower layer importing a higher one: shared code importing a feature, or logic importing an API handler
    if ((top(a.areaId).central && !top(b.areaId).central) || (b.kind === 'controller' && a.kind !== 'entry' && a.kind !== 'controller')) g.upward = true;
  }
  // district import graph for mutual and longer cycles
  const edges = new Map<string, Set<string>>();
  for (const g of aggs.values()) if (g.imports) edges.set(g.from, (edges.get(g.from) ?? new Set()).add(g.to));
  const reaches = (from: string, to: string, skip: [string, string]): boolean => {
    const seen = new Set([from]), queue = [from];
    while (queue.length) {
      const u = queue.shift()!;
      for (const v of edges.get(u) ?? []) {
        if (u === skip[0] && v === skip[1]) continue;
        if (v === to) return true;
        if (!seen.has(v)) { seen.add(v); queue.push(v); }
      }
    }
    return false;
  };
  const out: Flow[] = [];
  for (const g of aggs.values()) {
    const flags: FlowFlag[] = [];
    if (g.imports && aggs.get(g.to + '>' + g.from)?.imports) flags.push('mutual');
    // part of a longer cycle: back from the target to the source without the direct way back
    if (g.imports && reaches(g.to, g.from, [g.to, g.from])) flags.push('cycle');
    if (g.imports && g.fromCity !== g.toCity) flags.push('cross-city');
    if (g.upward) flags.push('upward');
    const a = w.graph.all('entrance', g.from), b = w.graph.all('entrance', g.to);
    let path = null;
    if (g.calls && g.fromCity !== g.toCity) {
      // calls enter through the gate most of them use
      const gate = [...g.gates].sort((x, y) => y[1] - x[1])[0][0];
      const gn = w.graph.find('gate', gate)!;
      const l1 = w.graph.best(a, [gn], { seg: (s) => major(s) && s.cityId !== g.toCity, through: (n) => n.kind !== 'gate' });
      const l2 = w.graph.best([gn], b, { seg: (s) => major(s) && s.cityId === g.toCity });
      path = l1 && l2 ? joinPaths(l1, l2) : null;
    } else path = w.graph.best(a, b, { seg: major, through: (n) => n.kind !== 'gate' });
    if (!path) continue;
    out.push({
      id: `f:${g.from}>${g.to}`, fromAreaId: g.from, toAreaId: g.to, fromCityId: g.fromCity, toCityId: g.toCity,
      imports: g.imports, calls: g.calls, cargo: [...g.cargo].sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1)).slice(0, 12).map(([id]) => id),
      points: path.points, segments: path.segs, flags, wiring: g.wiring,
    });
  }
  return out.sort((x, y) => (x.id < y.id ? -1 : 1));
}

/** Estates that import each other (one smell per pair) and one longer cycle of estates. */
export function tangleSmells(flows: Flow[], areas: Area[]): Smell[] {
  const name = (id: string | null) => areas.find((a) => a.id === id)?.name ?? '?';
  const path = (id: string | null) => areas.find((a) => a.id === id)?.path ?? '';
  const out: Smell[] = [];
  const seen = new Set<string>();
  for (const f of flows) {
    if (!f.flags.includes('mutual') || !f.fromAreaId || !f.toAreaId) continue;
    const k = [f.fromAreaId, f.toAreaId].sort().join('|');
    if (seen.has(k)) continue;
    seen.add(k);
    const back = flows.find((x) => x.fromAreaId === f.toAreaId && x.toAreaId === f.fromAreaId);
    out.push({
      id: 'sm-tangle-' + out.length, kind: 'tangle', severity: f.flags.includes('cycle') || back?.flags.includes('cycle') ? 'bad' : 'warn',
      title: `Splot osiedli: ${name(f.fromAreaId)} ↔ ${name(f.toAreaId)}`,
      detail: `${path(f.fromAreaId)} importuje ${path(f.toAreaId)} (${f.imports}×), a ${path(f.toAreaId)} importuje ${path(f.fromAreaId)} (${back?.imports ?? 0}×).`,
      buildingIds: [], areaIds: [f.fromAreaId, f.toAreaId], file: path(f.fromAreaId), line: null, function: null,
      value: f.imports + (back?.imports ?? 0), limit: 0,
    });
  }
  // one longer cycle: follow cycle-flagged flows until we are back
  const cyc = flows.filter((f) => f.flags.includes('cycle') && f.fromAreaId && f.toAreaId);
  for (const start of cyc) {
    const chain = [start.fromAreaId!];
    let cur = start.toAreaId!;
    for (let i = 0; i < 6 && cur !== chain[0]; i++) {
      chain.push(cur);
      const next = cyc.find((f) => f.fromAreaId === cur && !chain.slice(1).includes(f.toAreaId!) && f.toAreaId !== chain[chain.length - 2]);
      if (!next) break;
      cur = next.toAreaId!;
    }
    if (cur === chain[0] && chain.length >= 3) {
      out.push({
        id: 'sm-tangle-cycle', kind: 'tangle', severity: 'bad', title: `Cykl osiedli: ${[...chain, chain[0]].map(name).join(' → ')}`,
        detail: `Importy biegną w kółko przez ${chain.length} osiedla: ${[...chain, chain[0]].map(path).join(' → ')}.`,
        buildingIds: [], areaIds: chain, file: path(chain[0]), line: null, function: null, value: chain.length, limit: 2,
      });
      break;
    }
  }
  return out;
}
