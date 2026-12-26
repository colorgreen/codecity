// Derive everything the 3D scene shows from the app state.
import type { App } from './app';
import { lensColor } from '../logic/lens';
import { TILE_H, WALL_H } from '../scene/cities';
import type { BubbleData } from '../ui/bubbles';
import type { Area, Road, Shape, Turn } from '../types';
import { modelTop } from '../logic/kinds';
import { roadsOfArea, roadsOfBuilding, shapeTraffic, spokes } from '../logic/cargo';
import { streetPath, type StreetItem } from '../scene/streets';
import type { Traffic } from '../scene/carts';
import type { Sel } from './state';
import { isStrongShared } from '../logic/shared';

export const COL = {
  sel: 0xffd21f, writer: 0xff7a1a, reader: 0x2f8fff, caller: 0x22c3c3, user: 0xc77dd6, shared: 0xd9822a,
  change: 0xffb547, defer: 0xf08c2b, accept: 0x7f93b0,
};
const AMBIENT_ROUTES = 24;
/** An estate with more border imports than this shows one street per neighbouring estate and direction, not one per import. */
export const AREA_STREETS_MAX = 40;

/** Border imports of a big estate folded into one street per (neighbouring estate, direction); a street stands for all its roads. */
export function areaSpokes(
  crossing: Road[], inside: Set<string>, areaOf: (bid: string) => string | undefined,
  centre: (bid: string) => { x: number; z: number } | null, area: (id: string) => Area | undefined, ownId: string,
): StreetItem[] {
  const groups = new Map<string, { kind: 'in' | 'out'; other: string; roads: Road[] }>();
  for (const r of crossing) {
    const fromIn = inside.has(areaOf(r.from) ?? '');
    const other = areaOf(fromIn ? r.to : r.from) ?? '';
    const key = (fromIn ? 'out:' : 'in:') + other;
    const g = groups.get(key) ?? { kind: fromIn ? 'out' as const : 'in' as const, other, roads: [] };
    g.roads.push(r);
    groups.set(key, g);
  }
  const mid = (ids: string[], fallback: Area | undefined) => {
    const pts = ids.map(centre).filter((p): p is { x: number; z: number } => !!p);
    if (pts.length) return { x: pts.reduce((s, p) => s + p.x, 0) / pts.length, z: pts.reduce((s, p) => s + p.z, 0) / pts.length };
    return fallback ? { x: fallback.rect.x + fallback.rect.w / 2, z: fallback.rect.z + fallback.rect.d / 2 } : null;
  };
  const out: StreetItem[] = [];
  for (const [key, g] of groups) {
    const ours = mid(g.roads.map((r) => (g.kind === 'out' ? r.from : r.to)), area(ownId));
    const theirs = mid(g.roads.map((r) => (g.kind === 'out' ? r.to : r.from)), area(g.other));
    if (!ours || !theirs) continue;
    out.push({ id: `spoke:${ownId}:${key}`, kind: g.kind, points: g.kind === 'out' ? streetPath(ours, theirs) : streetPath(theirs, ours), roadIds: g.roads.map((r) => r.id) });
  }
  return out;
}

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

/** Shapes whose cargo is highlighted now: the selected shape, or the cargo changes of the selected event or step. */
export function focusShapes(app: App): string[] {
  const s = app.sel, turn = app.turnCtl.turn;
  if (s?.t === 'sh') return [s.id];
  if (s?.t === 'ev') return turn?.events.find((e) => e.id === s.id)?.shapeIds ?? [];
  if (!s && turn?.phase === 'build') return turn.steps[app.turnCtl.step]?.changes.flatMap((c) => c.shapeIds ?? []) ?? [];
  return [];
}

/** Streets for the selection: a building's imports (spokes for a shared building), an estate's border imports, roads with focus cargo. */
export function streetItems(app: App, ctx: Sel | null, cargo: string[]): StreetItem[] {
  const idx = app.idx!, world = app.world!;
  const centre = (id: string) => { const b = idx.building(id); return b ? { x: b.x + b.w / 2, z: b.z + b.d / 2 } : null; };
  const out: StreetItem[] = [];
  const road = (id: string, kind: StreetItem['kind']) => {
    const r = idx.roads.get(id), a = r && centre(r.from), b = r && centre(r.to);
    if (r && a && b) out.push({ id: r.id, kind, points: streetPath(a, b), roadIds: [r.id] });
  };
  if (ctx?.t === 'b') {
    const b = idx.building(ctx.id);
    if (b) {
      const roads = roadsOfBuilding(world.roads, b.id);
      for (const r of roads) if (r.from === b.id) road(r.id, 'out');
      if (b.shared) {
        const c = centre(b.id)!;
        for (const sp of spokes(world.roads, idx.areaOf, b.id, b.usedBy)) {
          const pts = sp.roads.map((r) => centre(r.from)).filter((p): p is { x: number; z: number } => !!p);
          const a = idx.area(sp.areaId);
          const end = pts.length ? { x: pts.reduce((s, p) => s + p.x, 0) / pts.length, z: pts.reduce((s, p) => s + p.z, 0) / pts.length }
            : a ? { x: a.rect.x + a.rect.w / 2, z: a.rect.z + a.rect.d / 2 } : null;
          if (end) out.push({ id: `spoke:${b.id}:${sp.areaId}`, kind: 'spoke', points: streetPath(end, c), roadIds: sp.roads.map((r) => r.id) });
        }
        for (const r of roads) if (r.to === b.id && r.from !== b.id && idx.areaOf(r.from) === b.areaId) road(r.id, 'in');
      } else for (const r of roads) if (r.to === b.id) road(r.id, 'in');
    }
  } else if (ctx?.t === 'a') {
    const inside = idx.tree.subtree(ctx.id);
    const crossing = roadsOfArea(world.roads, idx.areaOf, idx.tree, ctx.id);
    if (crossing.length <= AREA_STREETS_MAX) for (const r of crossing) road(r.id, inside.has(idx.areaOf(r.from) ?? '') ? 'out' : 'in');
    else out.push(...areaSpokes(crossing, inside, idx.areaOf, centre, (id) => idx.area(id), ctx.id));
  }
  if (cargo.length) {
    const shown = new Set(out.map((i) => i.id));
    for (const id of shapeTraffic(world, cargo).roads) if (!shown.has(id)) road(id, 'cargo');
  }
  return out;
}

export function syncScene(app: App): void {
  const idx = app.idx!, world = app.world!, stage = app.stage, sel = app.sel;
  const turn = app.turnCtl.turn;
  const accent = new Map<number, number>();
  const rings = new Map<number, number>();
  let focus: Set<number> | null = null;
  const bi = (id: string | null | undefined) => (id ? idx.bIndex.get(id) : undefined);
  const ring = (id: string, c: number) => { const i = bi(id); if (i !== undefined && !rings.has(i) && !accent.has(i)) rings.set(i, c); };
  stage.markers.select(null);
  stage.areas.select(null);
  if (sel?.t === 'b' && bi(sel.id) !== undefined) {
    accent.set(bi(sel.id)!, COL.sel);
    stage.markers.select(bi(sel.id)!);
  } else if (sel?.t === 'a' && idx.area(sel.id)) {
    stage.areas.select(sel.id);
    focus = new Set(idx.tree.buildingsIn(sel.id).map((id) => bi(id)!).filter((i) => i !== undefined));
    for (const b of world.buildings) if (isStrongShared(b) && b.usedBy.some((u) => idx.tree.contains(sel.id, u))) { ring(b.id, COL.shared); focus.add(bi(b.id)!); }
  } else if (sel?.t === 'sh') {
    const s = idx.shapes.get(sel.id);
    if (s) focus = shapeFocus(s, ring, bi);
  } else if (sel?.t === 'st') {
    for (const rid of sel.ids ?? [sel.id]) { const r = idx.roads.get(rid); if (r) { ring(r.from, COL.caller); ring(r.to, COL.sel); } }
  } else if (sel?.t === 'g' || sel?.t === 'ep') {
    const g = sel.t === 'g' ? idx.gates.get(sel.id) : idx.endpoints.get(sel.id)?.gate;
    if (g) stage.markers.select(null, { x: g.x, z: g.z, r: g.width + 6 });
    if (g) ring(g.buildingId, COL.sel);
  } else if (sel?.t === 'ev' || sel?.t === 'sm') {
    const id = sel.t === 'ev' ? turn?.events.find((e) => e.id === sel.id)?.buildingId : world.smells.find((s) => s.id === sel.id)?.buildingIds[0];
    const i = bi(id);
    if (i !== undefined) stage.markers.select(i);
  }
  // routes, traffic and callers
  const cargo = focusShapes(app);
  const cargoTraffic = shapeTraffic(world, cargo);
  const cargoRoutes = cargoTraffic.routes.map((id) => idx.routeIndex.get(id)!).filter((i) => i !== undefined);
  if (sel?.t === 'a') cargoRoutes.push(...idx.routesOfArea(sel.id));
  const routes = [...new Set([...selectedRoutes(app), ...app.extraRoutes, ...cargoRoutes])];
  for (const ri of routes) ring(world.routes[ri].fromBuildingId, COL.caller);
  let focusRoutes = routes;
  if (turn && !routes.length) {
    const changed = changedBuildings(turn);
    focusRoutes = world.routes.map((r, i) => (changed.has(r.fromBuildingId) || changed.has(r.toBuildingId) ? i : -1)).filter((i) => i >= 0);
  }
  if (app.follow !== null) { const fi = idx.routeIndex.get(app.follow); if (fi !== undefined && !focusRoutes.includes(fi)) focusRoutes = [...focusRoutes, fi]; }
  const ambient: number[] = [];
  if (!app.reduced && world.routes.length) {
    const step = Math.max(1, Math.floor(world.routes.length / AMBIENT_ROUTES));
    for (let i = 0; i < world.routes.length && ambient.length < AMBIENT_ROUTES; i += step) ambient.push(i);
  }
  // streets for the selection (a selected street keeps the streets of the building or estate it came from)
  const items = streetItems(app, app.streetContext, cargo);
  stage.streets.set(items);
  stage.streets.select(sel?.t === 'st' ? sel.id : null);
  stage.carts.setTraffic(traffic(app, focusRoutes, ambient, items));
  stage.carts.update(0);
  stage.roads.highlight(new Set(focusRoutes.map((i) => world.routes[i].id)));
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

function shapeFocus(s: Shape, ring: (id: string, c: number) => void, bi: (id: string) => number | undefined): Set<number> {
  const focus = new Set<number>();
  for (const w of s.writers) ring(w, COL.writer);
  for (const r of s.readers) ring(r, COL.reader);
  for (const u of s.users) ring(u, COL.user);
  for (const id of [...s.writers, ...s.readers, ...s.users]) { const i = bi(id); if (i !== undefined) focus.add(i); }
  return focus;
}

function traffic(app: App, focusRoutes: number[], ambient: number[], streets: StreetItem[]): Traffic[] {
  const idx = app.idx!, world = app.world!;
  const kindOf = (id: string | null | undefined) => (id ? idx.shapes.get(id)?.kind ?? null : null);
  const lanes: Traffic[] = [];
  const fset = new Set(focusRoutes);
  for (const ri of [...focusRoutes, ...ambient.filter((i) => !fset.has(i))]) {
    const r = world.routes[ri];
    lanes.push({ owner: { type: 'route', id: r.id }, points: r.points, out: kindOf(r.cargo?.request), back: kindOf(r.cargo?.response), carts: fset.has(ri) ? 3 : 1 });
  }
  const selId = app.sel?.t === 'st' ? app.sel.id : null;
  for (const s of streets) {
    const cargo = [...new Set(s.roadIds.flatMap((id) => idx.roads.get(id)?.cargo ?? []))];
    if (!cargo.length && s.id !== selId) continue;
    lanes.push({ owner: { type: 'street', id: s.id }, points: s.points, out: kindOf(cargo[0]), back: kindOf(cargo[1] ?? cargo[0]), carts: s.id === selId ? 3 : 1 });
  }
  return lanes;
}

export function bubbleItems(app: App): BubbleData[] {
  const idx = app.idx!, world = app.world!, turn = app.turnCtl.turn;
  const out: BubbleData[] = [];
  const at = (bid: string) => {
    const b = idx.building(bid);
    return b ? { x: b.x + b.w / 2, y: TILE_H + modelTop(b) + 1.2, z: b.z + b.d / 2, cityId: b.cityId, areaChain: idx.tree.chain(b.areaId).map((a) => a.id) } : null;
  };
  if (!turn) {
    for (const s of world.smells) {
      const a = s.buildingIds[0] ? at(s.buildingIds[0]) : null;
      if (!a) continue;
      out.push({ id: 'sm:' + s.id, anchorKey: 'b:' + s.buildingIds[0], ...a, severity: s.severity, ref: { type: 'smell', id: s.id },
        kind: s.kind, title: s.title, state: 'smell',
        // with a selection only its own smell keeps the title; the rest shrink to icons so they do not bury the map
        compact: !!app.sel && !(app.sel.t === 'sm' && app.sel.id === s.id) && !(app.sel.t === 'b' && s.buildingIds.includes(app.sel.id)), quiet: s.severity !== 'bad', closeOnly: s.severity !== 'bad' });
    }
    return out;
  }
  if (turn.phase === 'build') return out;
  // events in data-only files have no building: their bubble stands over the north wall of their city
  const loose = turn.events.filter((e) => !(e.buildingId && idx.building(e.buildingId)) && e.cityId && idx.cities.get(e.cityId));
  for (const e of turn.events) {
    let a = e.buildingId ? at(e.buildingId) : null;
    if (!a && loose.includes(e)) {
      const c = idx.cities.get(e.cityId!)!, k = loose.filter((x) => x.cityId === e.cityId).indexOf(e), n = loose.filter((x) => x.cityId === e.cityId).length;
      a = { x: c.rect.x + c.rect.w * (0.5 + (k - (n - 1) / 2) * 0.06), y: WALL_H + 3, z: c.rect.z, cityId: c.id, areaChain: [] };
    }
    if (!a) continue;
    const d = turn.decisions[e.id];
    if (d === 'fix' && (turn.phase === 'result' || turn.phase === 'accepted')) continue;
    if (turn.phase === 'accepted' && !d) continue;
    const gate = e.buildingId ? idx.gateForLine(e.buildingId, e.line) : undefined;
    const pos = gate ? { x: gate.x, y: WALL_H + 7, z: gate.z } : a;
    out.push({
      id: 'ev:' + e.id, anchorKey: gate ? 'g:' + gate.id : 'b:' + (e.buildingId ?? 'e:' + e.id), ...a, ...pos,
      severity: e.severity, ref: { type: 'event', id: e.id }, kind: e.kind, title: e.title,
      state: d ?? (e.verdict === 'refuted' ? 'refuted' : 'open'), compact: turn.phase === 'accepted',
      quiet: !!d || e.verdict === 'refuted',
    });
  }
  return out;
}
