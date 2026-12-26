// Derive everything the 3D scene shows from the app state.
import type { App } from './app';
import { lensColor } from '../logic/lens';
import { TILE_H, WALL_H } from '../scene/cities';
import type { BubbleData } from '../ui/bubbles';
import type { Turn } from '../types';
import { modelTop } from '../logic/kinds';

export const COL = { sel: 0xffd21f, writer: 0xff7a1a, reader: 0x2f8fff, caller: 0x22c3c3, change: 0xffb547, defer: 0xf08c2b, accept: 0x7f93b0 };
const AMBIENT_ROUTES = 24;

export function selectedRoutes(app: App): number[] {
  const idx = app.idx!, s = app.sel;
  if (!s) return [];
  if (s.t === 'g') return idx.routesOfGate(s.id);
  if (s.t === 'ep') return idx.routesOfEndpoint(s.id);
  if (s.t === 'b') return idx.routesOfBuilding(s.id);
  if (s.t === 'r') { const i = idx.routeIndex.get(s.id); return i === undefined ? [] : [i]; }
  return [];
}

export function changedBuildings(turn: Turn, upto = Infinity): Set<string> {
  const out = new Set<string>();
  for (const st of turn.steps) if (st.index <= upto) for (const c of st.changes) if (c.buildingId) out.add(c.buildingId);
  return out;
}

export function syncScene(app: App): void {
  const idx = app.idx!, world = app.world!, stage = app.stage, sel = app.sel;
  const turn = app.turnCtl.turn;
  const accent = new Map<number, number>();
  const rings = new Map<number, number>();
  let focus: Set<number> | null = null;
  const bi = (id: string | null | undefined) => (id ? idx.bIndex.get(id) : undefined);
  stage.markers.select(null);
  if (sel?.t === 'b' && bi(sel.id) !== undefined) {
    accent.set(bi(sel.id)!, COL.sel);
    stage.markers.select(bi(sel.id)!);
  } else if (sel?.t === 'en') {
    const e = idx.entities.get(sel.id);
    if (e) {
      focus = new Set();
      for (const w of e.writers) { const i = bi(w); if (i !== undefined) { rings.set(i, COL.writer); focus.add(i); } }
      for (const r of e.readers) { const i = bi(r); if (i !== undefined) { if (!rings.has(i)) rings.set(i, COL.reader); focus.add(i); } }
      const d = bi(e.buildingId);
      if (d !== undefined) { accent.set(d, COL.sel); stage.markers.select(d); focus.add(d); }
    }
  } else if (sel?.t === 'sc') {
    const d = bi(idx.schemas.get(sel.id)?.buildingId);
    if (d !== undefined) { accent.set(d, COL.sel); stage.markers.select(d); }
  } else if (sel?.t === 'g' || sel?.t === 'ep') {
    const g = sel.t === 'g' ? idx.gates.get(sel.id) : idx.endpoints.get(sel.id)?.gate;
    if (g) stage.markers.select(null, { x: g.x, z: g.z, r: g.width + 6 });
    const h = bi(g?.buildingId);
    if (h !== undefined) rings.set(h, COL.sel);
  } else if ((sel?.t === 'ev' || sel?.t === 'sm')) {
    const id = sel.t === 'ev' ? turn?.events.find((e) => e.id === sel.id)?.buildingId : world.smells.find((s) => s.id === sel.id)?.buildingIds[0];
    const i = bi(id);
    if (i !== undefined) { stage.markers.select(i); }
  }
  // routes, traffic and callers
  const routes = [...new Set([...selectedRoutes(app), ...app.extraRoutes])];
  for (const ri of routes) {
    const r = world.routes[ri];
    const f = bi(r.fromBuildingId);
    if (f !== undefined && !rings.has(f) && !accent.has(f)) rings.set(f, COL.caller);
  }
  let focusRoutes = routes;
  if (turn && !routes.length) {
    const changed = changedBuildings(turn);
    focusRoutes = world.routes.map((r, i) => (changed.has(r.fromBuildingId) || changed.has(r.toBuildingId) ? i : -1)).filter((i) => i >= 0);
  }
  const ambient: number[] = [];
  if (!app.reduced && world.routes.length) {
    const step = Math.max(1, Math.floor(world.routes.length / AMBIENT_ROUTES));
    for (let i = 0; i < world.routes.length && ambient.length < AMBIENT_ROUTES; i += step) ambient.push(i);
  }
  if (app.follow !== null && !focusRoutes.includes(app.follow)) focusRoutes = [...focusRoutes, app.follow];
  stage.carts.setTraffic(focusRoutes, ambient);
  stage.carts.update(0);
  stage.roads.highlight(new Set(focusRoutes.map((i) => world.routes[i].id)));
  // streets on demand
  const det = sel?.t === 'b' ? app.details.get(sel.id) : undefined;
  if (app.streets && det) {
    const b = idx.building(sel!.id)!;
    stage.roads.showStreets(b, det.importsOut.map((id) => idx.building(id)!).filter(Boolean), det.importsIn.map((id) => idx.building(id)!).filter(Boolean));
  } else stage.roads.showStreets(null, [], []);
  // scaffolding
  const scaf: number[] = [];
  if (turn && turn.phase !== 'accepted') {
    const upto = turn.phase === 'build' ? app.turnCtl.step : Infinity;
    for (const id of changedBuildings(turn, upto)) { const i = bi(id); if (i !== undefined) scaf.push(i); }
  }
  stage.scaffold.set(scaf);
  // pennants for remaining events after acceptance
  const pennants: { bi: number; color: number }[] = [];
  if (turn?.phase === 'accepted') {
    for (const e of turn.events) {
      const a = turn.decisions[e.id];
      const i = bi(e.buildingId);
      if (i !== undefined && (a === 'defer' || a === 'accept')) pennants.push({ bi: i, color: a === 'defer' ? COL.defer : COL.accept });
    }
  }
  stage.markers.pennants(pennants);
  stage.markers.ring(rings);
  stage.buildings.paint(app.lens === 'kind' ? null : (b) => lensColor(b, app.lens), focus, accent);
  app.bubbles.set(bubbleItems(app));
}

export function bubbleItems(app: App): BubbleData[] {
  const idx = app.idx!, world = app.world!, turn = app.turnCtl.turn;
  const out: BubbleData[] = [];
  const at = (bid: string) => {
    const b = idx.building(bid);
    return b ? { x: b.x + b.w / 2, y: TILE_H + modelTop(b) + 1.2, z: b.z + b.d / 2, cityId: b.cityId, districtId: b.districtId } : null;
  };
  if (!turn) {
    for (const s of world.smells) {
      const a = s.buildingIds[0] ? at(s.buildingIds[0]) : null;
      if (!a) continue;
      out.push({ id: 'sm:' + s.id, anchorKey: 'b:' + s.buildingIds[0], ...a, severity: s.severity, ref: { type: 'smell', id: s.id },
        kind: s.kind, title: s.title, state: 'smell', compact: false, quiet: s.severity !== 'bad', closeOnly: s.severity !== 'bad' });
    }
    return out;
  }
  if (turn.phase === 'build') return out;
  for (const e of turn.events) {
    if (!e.buildingId) continue;
    const a = at(e.buildingId);
    if (!a) continue;
    const d = turn.decisions[e.id];
    if (d === 'fix' && (turn.phase === 'result' || turn.phase === 'accepted')) continue;
    if (turn.phase === 'accepted' && !d) continue;
    const gate = idx.gateForLine(e.buildingId, e.line);
    const pos = gate ? { x: gate.x, y: WALL_H + 7, z: gate.z } : a;
    out.push({
      id: 'ev:' + e.id, anchorKey: gate ? 'g:' + gate.id : 'b:' + e.buildingId, ...a, ...pos,
      severity: e.severity, ref: { type: 'event', id: e.id }, kind: e.kind, title: e.title,
      state: d ?? (e.verdict === 'refuted' ? 'refuted' : 'open'), compact: turn.phase === 'accepted',
      quiet: !!d || e.verdict === 'refuted',
    });
  }
  return out;
}
