// Derive everything the 3D scene shows from the app state.
import type { App } from './app';
import { lensColor } from '../logic/lens';
import { TILE_H, GATE_H as WALL_H } from '../scene/levels';
import { mapWorkMarks } from '../logic/work';
import { CHANGE_STYLE, changeClusters, changeMarks } from '../logic/changes';
import { linksFor } from '../logic/resources';
import type { BubbleData } from '../ui/bubbles';
import type { Flow, Network, PlanChanges, Shape, Street, StreetQuery, Turn, World } from '../types';
import { modelTop } from '../logic/kinds';
import { shapeTraffic } from '../logic/cargo';
import type { StreetItem } from '../scene/streets';
import { withTails } from '../logic/streetTails';
import { dirShown, streetDir, type DepContext } from '../logic/deps';
import { implLinks, implSelection, styleColor, withoutImplRoads } from '../logic/abstractions';
import { mutualStreets, partnerArea } from '../logic/web';
import { insideRect, planItems, type FlowState } from '../scene/flows';
import { isStrongShared } from '../logic/shared';
import { flowsBetween, flowsOfArea, onSide, routesOfFlow, streetsOfFlow } from '../logic/flows';
import { NetIndex, type XZ } from '../logic/network';
import { ghostLots, ghostNetwork, ghostStreets, planLinesToDoors } from '../logic/ghostStreets';
import type { Marker } from '../ui/attention';
import { midpoint, pointAt, type Sign, type SignGroup } from '../ui/signs';
import { chronicleGround } from '../logic/chronicle';
import { agentWorkValues, clusterPoint, decisionGroupLabel, groupByPlace, levelMarker, SITE_STATUS } from '../logic/insights';
import { insightBuildingColor, insightGroundColor, isInsightLens } from '../logic/lens';
import { lineageTint, selectedLineage, trafficLanes, trafficStyle } from './ruch';
import { afterMarks } from '../logic/after';
import { useCaseScene, useCaseSigns } from './usecaseScene';
import { gateLinks, type GateLink } from '../logic/netPath';
import { markerShown, siteFamily, turnEventShown } from '../logic/mapLayers';
import { dependencySentence, endpointSentence, isForbidden, isWarning, moreWarningsText, PLAN_FLAG_TEXT, planLines, planShown, resourceSentence, WARN_PILLS, WARN_PILLS_SMALL, warningPills, worstFlags } from '../logic/planChanges';

export const COL = {
  sel: 0xffd21f, writer: 0xff7a1a, reader: 0x2f8fff, caller: 0x22c3c3, user: 0xc77dd6, shared: 0xd9822a,
  change: 0xffb547, defer: 0xf08c2b, accept: 0x7f93b0, decision: 0xe6b400,
};
/** A city-to-city flow asks for the streets of at most this many source estates. */
const FLOW_QUERY_MAX = 8;

/** Is a building on one side of a flow (in its area, or in its city for a city-to-city flow)? */
export function flowSide(app: App) {
  const idx = app.idx!;
  return (areaId: string | null, cityId: string, bid: string) => onSide(idx.tree, idx.areaOf, (b) => idx.building(b)?.cityId, areaId, cityId, bid);
}

export function routesOfFlowIdx(app: App, f: Flow): number[] {
  return routesOfFlow(app.world!.routes, f, flowSide(app)).map((r) => app.idx!.routeIndex.get(r.id)!);
}

export function selectedRoutes(app: App): number[] {
  const idx = app.idx!, s = app.sel;
  if (!s) return [];
  if (s.t === 'g') return idx.routesOfGate(s.id);
  if (s.t === 'br') return idx.routesOfBridge(s.id);
  if (s.t === 'ep') return idx.routesOfEndpoint(s.id);
  if (s.t === 'b') return idx.routesOfBuilding(s.id);
  if (s.t === 'r') { const i = idx.routeIndex.get(s.id); return i === undefined ? [] : [i]; }
  if (s.t === 'fl') { const f = app.world!.flows.find((x) => x.id === s.id); return f ? routesOfFlowIdx(app, f) : []; }
  return [];
}

/** Street queries of a flow: its source estate, or for a city-to-city flow the estates its cross-city imports leave from. */
export function flowQueries(app: App, f: Flow): StreetQuery[] {
  if (f.fromAreaId) return [{ areaId: f.fromAreaId }];
  const idx = app.idx!, side = flowSide(app);
  const areas = new Set<string>();
  for (const r of app.world!.roads) if (side(null, f.fromCityId, r.from) && side(null, f.toCityId, r.to)) { const a = idx.tree.district(idx.areaOf(r.from))?.id; if (a) areas.add(a); }
  return [...areas].slice(0, FLOW_QUERY_MAX).map((areaId) => ({ areaId }));
}

/** The new files of a PR whose own dependencies are read for its web (one request per file). */
const PR_GHOSTS_MAX = 12;

/**
 * Whose dependencies the map draws. In a review it is the pull request: the changed files with everything they import
 * and everything that imports them, and it stays while a building, an estate, a finding, a change or a street
 * of it is looked at. A shape or a flow picked over it shows its own.
 */
export function webContext(app: App): { t: string; id: string } | null {
  const ctx = app.streetContext, turn = app.turnCtl.turn;
  if (!turn || app.hypothetical || (ctx && (ctx.t === 'sh' || ctx.t === 'fl'))) return ctx;
  return { t: 'pr', id: turn.pr.id };
}

/** Buildings of the files the open PR changes. */
export function prBuildings(app: App): Set<string> {
  const out = new Set<string>();
  for (const s of app.turnCtl.turn?.steps ?? []) for (const c of s.changes) if (c.buildingId && app.idx!.building(c.buildingId)) out.add(c.buildingId);
  return out;
}

/** The streets wanted for the selection context: a cache key and the queries to ask the server. */
export function streetRequest(app: App): { key: string; queries: StreetQuery[] } | null {
  const ctx = webContext(app);
  if (!ctx) return null;
  const qs: StreetQuery[] = ctx.t === 'pr' ? [{ prId: ctx.id }] : ctx.t === 'b' ? [{ buildingId: ctx.id }] : ctx.t === 'a' ? [{ areaId: ctx.id }] : ctx.t === 'sh' ? [{ shapeId: ctx.id }]
    : ctx.t === 'ev' ? (app.turnCtl.turn?.events.find((e) => e.id === ctx.id)?.shapeIds ?? []).slice(0, 1).map((shapeId) => ({ shapeId }))
      : ctx.t === 'fl' && app.flowStreets === ctx.id ? (() => { const f = app.world!.flows.find((x) => x.id === ctx.id); return f ? flowQueries(app, f) : []; })()
        : [];
  if (!qs.length) return null;
  return { key: `${app.key}|${ctx.t}:${ctx.id}|${qs.map((q) => Object.entries(q)[0].join('=')).join('&')}`, queries: qs };
}

/** Street items for the scene from the streets the server returned for the selection context. */
export function streetItems(app: App, ctx: { t: string; id: string } | null, streets: Street[]): StreetItem[] {
  if (!ctx || !streets.length) return [];
  const idx = app.idx!;
  let list = streets;
  if (ctx.t === 'fl') {
    const f = app.world!.flows.find((x) => x.id === ctx.id);
    list = f ? streetsOfFlow(streets, f, idx.tree, (id) => idx.roads.get(id), flowSide(app)) : [];
  }
  const dctx = depContext(app, ctx);
  const road = (id: string) => idx.roads.get(id);
  // a building's import of an abstraction it implements is drawn as an "implementuje" link, not as a street (an estate
  // has no such links: its web shows every import)
  if (dctx?.t === 'b') list = withoutImplRoads(list, road, idx.abs);
  const out: StreetItem[] = [];
  const both = dctx ? mutualStreets(dctx, list, (s) => streetDir(dctx, s, road, idx.areaOf), road, idx.areaOf, (id) => idx.building(id)?.kind === 'entry') : null;
  for (const [i, s] of list.entries()) {
    let kind: StreetItem['kind'] = ctx.t === 'fl' ? 'flow' : 'cargo', partner: string | null = null;
    if (dctx) {
      // a building or an estate: "Zależy od" and "Używają go", each switched on and off on its card
      const d = streetDir(dctx, s, road, idx.areaOf);
      // between two changed files: always shown, the inside of the PR is what a review is about
      const within = dctx.t === 'pr' && d === 'internal';
      if (!within && !dirShown(d, app.depShow)) continue;
      kind = within ? 'out' : d;
      partner = partnerArea(s, d);
    }
    out.push({ id: s.id, kind, points: s.points, segments: s.segments ?? [], roadIds: s.roadIds, count: s.count, cargo: s.cargo, ...(partner ? { partner } : {}), ...(both?.has(i) ? { mutual: true } : {}) });
  }
  // a building's bundles end at the far estate's entrance: their tails go on over its lanes to each file's door
  return dctx?.t === 'b' || dctx?.t === 'pr' ? withTails(out, app.world!.network, road, dctx.id) : out;
}

/** The estates at the ends of a selected estate's web, each in the colour of its roads (the estate it stands in is no end). */
export function webEnds(app: App, items: StreetItem[]): { id: string; color: number }[] {
  const ctx = webContext(app), tree = app.idx!.tree, theme = app.theme;
  if (ctx?.t !== 'a') return [];
  const ends = new Map<string, { out: number; in: number; mutual: boolean }>();
  for (const i of items) {
    if (!i.partner || (i.kind !== 'out' && i.kind !== 'in') || tree.contains(i.partner, ctx.id)) continue;
    const e = ends.get(i.partner) ?? { out: 0, in: 0, mutual: false };
    e[i.kind] += i.count;
    e.mutual ||= !!i.mutual;
    ends.set(i.partner, e);
  }
  return [...ends].map(([id, e]) => ({ id, color: e.mutual ? theme.mutual : theme.street[e.out >= e.in ? 0 : 1] }));
}

/** Today's roads with a door for every new file of the open PR (null without a turn, and on "Po", where they are built). */
export function ghostNet(app: App): NetIndex | null {
  const turn = app.turnCtl.turn, net = app.world?.network;
  if (!turn || !net || poBefore(app)) return null;
  const hit = ghostNets.get(turn);
  if (hit?.from === net) return hit.idx;
  const idx = new NetIndex(ghostNetwork(net, ghostLots(turn), app.world!.buildings));
  ghostNets.set(turn, { from: net, idx });
  return idx;
}
/** Building ids by path (of the world drawn now). */
function pathIds(world: World): Map<string, string> {
  let m = pathMaps.get(world);
  if (!m) pathMaps.set(world, m = new Map(world.buildings.map((b) => [b.path, b.id])));
  return m;
}
const pathMaps = new WeakMap<World, Map<string, string>>();
const ghostNets = new WeakMap<Turn, { from: Network; idx: NetIndex }>();

/** The dependencies of a selected new file (a ghost), once its change is read: its own streets, by the same switches. */
export function ghostItems(app: App, net: NetIndex | null): StreetItem[] {
  // a PR's web: every new file's dependencies, as they are read
  if (webContext(app)?.t === 'pr') {
    const added = net ? ghostLots(app.turnCtl.turn!).slice(0, PR_GHOSTS_MAX) : [];
    return added.flatMap(({ path }) => {
      const load = app.changeCtl.load(path);
      return load.state === 'ok' ? ghostStreets(net!.net, load.detail).filter((s) => dirShown(s.kind, app.depShow)) : [];
    });
  }
  if (app.sel?.t !== 'ch' || !net || !app.changeCtl.where(app.sel.id)?.site) return [];
  if (app.changeCtl.change(app.sel.id)?.status !== 'added') return [];
  const load = app.changeCtl.load(app.sel.id);
  return load.state === 'ok' ? ghostStreets(net.net, load.detail).filter((s) => dirShown(s.kind, app.depShow)) : [];
}

/** The "implementuje" links the map draws: a single selected building's, with the group on (none otherwise). */
export function selectedImplLinks(app: App): ReturnType<typeof implLinks> {
  const bid = implSelection(app.sel, app.depShow.impl);
  return bid ? implLinks(app.idx!.abs, { t: 'b', id: bid }, app.absStyle) : [];
}

/** The dependency context of a selection: a building, or an estate with its whole subtree. */
export function depContext(app: App, ctx: { t: string; id: string } | null): DepContext | null {
  if (ctx?.t === 'pr') return { t: 'pr', id: ctx.id, ids: prBuildings(app) };
  if (ctx?.t === 'b') return { t: 'b', id: ctx.id };
  if (ctx?.t === 'a') return { t: 'a', id: ctx.id, inside: app.idx!.tree.subtree(ctx.id) };
  return null;
}

/** How each flow is drawn for the selection: the selected flow, an estate's flows or a tangle's flows stand out. */
export function flowStyle(app: App): { state: (f: Flow) => FlowState; selected: string | null } {
  const s = app.sel, idx = app.idx!, world = app.world!;
  const set = (list: Flow[]) => { const ids = new Set(list.map((f) => f.id)); return (f: Flow): FlowState => (ids.has(f.id) ? 'on' : 'dim'); };
  if (s?.t === 'fl') return { state: (f) => (f.id === s.id ? 'on' : 'dim'), selected: s.id };
  if (s?.t === 'a') return { state: set(flowsOfArea(world.flows, idx.tree, s.id)), selected: null };
  if (s?.t === 'sm') {
    const sm = world.smells.find((x) => x.id === s.id);
    if (sm?.areaIds.length) return { state: set(flowsBetween(world.flows, sm.areaIds)), selected: null };
  }
  if (s && s.t !== 'grp') return { state: () => 'dim', selected: null };
  if (app.chronicle.shown) return { state: () => 'dim', selected: null };
  // "Po" of a refactor: the after-world's own dependencies in full, unless the plan's changes are drawn over them (then
  // they step back as in any PR)
  if (app.turnCtl.turn && (!poBefore(app) || planLines(app.turnCtl.mapPlan).length)) return { state: () => 'dim', selected: null };
  return { state: () => 'normal', selected: null };
}

/** Marks of the PR's changes, all of them. */
export function turnMarks(app: App): ReturnType<typeof changeMarks> {
  const turn = app.turnCtl.turn, idx = app.idx!;
  if (!turn) return { marks: [], arrows: [] };
  // "Po" of a refactor proposal: the same changes on the town after the PR, matched by path (no ghosts, no arrows)
  const before = poBefore(app);
  if (before) return { marks: afterMarks(turn, before, app.world!).marks, arrows: [] };
  return changeMarks(turn.steps.flatMap((s) => s.changes), (id) => idx.building(id));
}

/**
 * "One gate" of an estate on the map: a selected sealed estate, a new estate of "Po", one whose boundary line is lit,
 * or the estate of a "Granice" line of the PR card (no selection). Its gates, bridges and the road to them.
 */
export function gateFocus(app: App): { areaId: string; isNew: boolean; links: GateLink[] } | null {
  const idx = app.idx, world = app.world, sel = app.sel;
  if (!idx || !world) return null;
  const po = poBefore(app);
  const isNew = (path: string) => !!po && !po.areas.some((a) => a.path === path);
  let id: string | null = null;
  if (sel?.t === 'a') {
    const a = idx.area(sel.id);
    if (a && (a.boundary?.sealed || isNew(a.path) || app.boundaryFocus === a.id)) id = a.id;
  } else if (!sel || sel.t === 'grp') id = app.boundaryFocus && idx.area(app.boundaryFocus) ? app.boundaryFocus : null;
  const a = id ? idx.area(id) : null;
  if (!a) return null;
  return { areaId: a.id, isNew: isNew(a.path), links: gateLinks(world, a, (x) => idx.tree.contains(a.id, x)) };
}

/** A gate's name for its tag: the path part ("superadmin /api/admin" → "/api/admin"), else the whole name. */
export function gateLabel(name: string): string { const i = name.indexOf(' /'); return i > 0 ? name.slice(i + 1) : name; }

/** Today's town while "Po" of a refactor proposal is shown (the scene shows the town after the PR), else null. */
export function poBefore(app: App) { return app.turnCtl.turn && app.turnCtl.view === 'po' ? app.turnCtl.beforeWorld : null; }

export function changedBuildings(turn: Turn, upto = Infinity): Set<string> {
  const out = new Set<string>();
  for (const st of turn.steps) if (st.index <= upto) for (const c of st.changes) if (c.buildingId) out.add(c.buildingId);
  return out;
}

/** Shapes whose cargo is highlighted now: the selected shape, or the cargo changes of the selected event. */
export function focusShapes(app: App): string[] {
  const s = app.sel, turn = app.turnCtl.turn;
  if (s?.t === 'sh') return [s.id];
  if (s?.t === 'ev') return turn?.events.find((e) => e.id === s.id)?.shapeIds ?? [];
  return [];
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
  const gateSel = sel?.t === 'g' ? sel.id : sel?.t === 'ep' ? idx.endpoints.get(sel.id)?.gate.id : sel?.t === 'r' ? idx.endpoints.get(idx.route(sel.id)?.endpointId ?? '')?.gate.id : undefined;
  stage.setBannerFocus(gateSel ? [gateSel] : sel?.t === 'br' ? idx.bridges.get(sel.id)?.gateIds ?? [] : []);
  if (sel?.t === 'b' && bi(sel.id) !== undefined) {
    accent.set(bi(sel.id)!, COL.sel);
    stage.markers.select(bi(sel.id)!);
  } else if (sel?.t === 'ch') {
    // a change keeps its colour: only the selection marker stands at its building or ghost
    const w = app.changeCtl.where(sel.id);
    const i = bi(w?.building?.id);
    if (i !== undefined) stage.markers.select(i);
    else if (w?.site) stage.markers.select(null, { x: w.site.x + w.site.w / 2, z: w.site.z + w.site.d / 2, r: Math.max(w.site.w, w.site.d) / 2 + 3 });
  } else if (sel?.t === 'a' && idx.area(sel.id)) {
    stage.areas.select(sel.id);
    focus = new Set(idx.tree.buildingsIn(sel.id).map((id) => bi(id)!).filter((i) => i !== undefined));
    // the boundary line of the card: its entrances from outside lit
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
  } else if (sel?.t === 'br') {
    for (const gid of idx.bridges.get(sel.id)?.gateIds ?? []) { const g = idx.gates.get(gid); if (g) ring(g.buildingId, COL.sel); }
  } else if (sel?.t === 'ev' || sel?.t === 'sm') {
    const id = sel.t === 'ev' ? turn?.events.find((e) => e.id === sel.id)?.buildingId : world.smells.find((s) => s.id === sel.id)?.buildingIds[0];
    const i = bi(id);
    if (i !== undefined) stage.markers.select(i);
    const sm = sel.t === 'sm' ? world.smells.find((s) => s.id === sel.id) : undefined;
    if (sm && !sm.buildingIds.length && sm.areaIds[0]) stage.areas.select(sm.areaIds[0]);
  } else if (sel?.t === 'fl') {
    const f = world.flows.find((x) => x.id === sel.id);
    if (f?.fromAreaId) stage.areas.select(f.fromAreaId);
  } else if (sel?.t === 'dec' || sel?.t === 'site') {
    const ins = app.insights;
    const d = sel.t === 'dec' ? ins.decisions.get(sel.id) : undefined, st = sel.t === 'site' ? ins.sites.get(sel.id) : undefined;
    const bids = d?.buildingIds ?? st?.buildingIds ?? [];
    const aids = d?.areaIds ?? st?.areaIds ?? [];
    focus = new Set(bids.map((id) => bi(id)).filter((i): i is number => i !== undefined));
    for (const id of bids) ring(id, sel.t === 'dec' ? COL.decision : COL.sel);
    if (!focus.size) focus = null;
    if (aids[0]) stage.areas.select(aids[0]);
  }
  // "one gate": the estate's gates at the river and their bridges lit, the road from its gatehouse to each gate one line
  // in the estate's accent colour; an estate reached only through an import entrance gets its entrance buildings ringed
  const gf = gateFocus(app);
  const gfColor = gf?.isNew ? CHANGE_STYLE.added.color : COL.sel;
  if (gf && sel?.t !== 'a') stage.areas.select(gf.areaId);
  if (gf) for (const id of idx.area(gf.areaId)?.boundary?.entrances ?? []) ring(id, gfColor);
  const gfLines = (gf?.links ?? []).flatMap((l) => [{ points: l.points, color: gfColor, width: 1 },
    ...(l.bridge ? [{ points: l.bridge.points, color: gfColor, width: 1.6 }] : [])]);
  stage.walls.setLinks(gfLines, TILE_H + 0.35);
  if (gf?.links.length) { for (const l of gf.links) ring(l.gate.buildingId, gfColor); }
  // the chronicle: the buildings touched in the selected week stay in colour
  const week = app.chronicle.view();
  if (week) focus = new Set([...week.buildings].map((id) => bi(id)).filter((i): i is number => i !== undefined));
  // a process ("Procesy"): its stops in colour and ringed, its roads lit, a cart on its legs; the rest steps back
  const uc = useCaseScene(app);
  if (uc) { focus = uc.focus; for (const [id, c] of uc.rings) ring(id, c); }
  // the estate split (app/split.ts): the proposed estates in their colours, a hovered row alone; the rest steps back
  // or an estate taking its annexes in (app/expand.ts)
  const ex = sel ? null : app.expand.scene();
  const sp = ex ?? (sel ? null : app.split.scene());
  if (sp) {
    focus = new Set([...sp.focus].map((id) => bi(id)).filter((i): i is number => i !== undefined));
    if (sp.areaId) stage.areas.select(sp.areaId);
  }
  // routes, traffic and callers
  const cargo = focusShapes(app);
  const cargoTraffic = shapeTraffic(world, cargo);
  const cargoRoutes = cargoTraffic.routes.map((id) => idx.routeIndex.get(id)!).filter((i) => i !== undefined);
  if (sel?.t === 'a') cargoRoutes.push(...idx.routesOfArea(sel.id));
  const routes = [...new Set([...selectedRoutes(app), ...app.extraRoutes, ...cargoRoutes])];
  for (const ri of routes) ring(world.routes[ri].fromBuildingId, COL.caller);
  let focusRoutes = routes;
  if (app.follow !== null) { const fi = idx.routeIndex.get(app.follow); if (fi !== undefined && !focusRoutes.includes(fi)) focusRoutes = [...focusRoutes, fi]; }
  app.focusRoutes = focusRoutes;
  // highlighted roads: the network segments of the focus routes (an older server: the route polylines)
  const net = stage.netIdx, segIds: string[] = [], legacy: XZ[][] = [];
  // inside a selected estate its lanes are not painted: buildings and doors stay visible (thin street lines show the use)
  const selRect = sel?.t === 'a' ? idx.area(sel.id)?.rect ?? null : null;
  for (const ri of focusRoutes) {
    const ids = net.routeSegments(world.routes[ri]);
    if (ids.length) segIds.push(...ids.filter((id) => { const sg = net.segs.get(id); return !sg || !insideRect(sg, net.pts(sg), selRect); }));
    else legacy.push(world.routes[ri].points);
  }
  // two maps of the same roads: the plan (dependencies as conduits, nothing moves) and Ruch (traffic lines and carts)
  const ruch = app.shown === 'ruch';
  // resources: the uses of a selected resource, or of the selected estate's district, ride the same conduits (in Ruch
  // the reads and writes are traffic lines, so the plan's uses step aside)
  const topArea = sel?.t === 'a' ? idx.tree.chain(sel.id)[0]?.id ?? null : null;
  const rsel = sel?.t === 'rs' ? sel.id : null;
  const links = ruch || uc ? [] : linksFor(world.resources, { resourceId: rsel, topAreaId: topArea });
  // inside the selected estate the lanes get only thin lines: its buildings and doors stay visible
  const inside = sel?.t === 'a' ? idx.area(sel.id)?.rect ?? null : null;
  // streets (shared shapes of data, a part of the plan) for the selection context, fetched from the server
  if (!ruch) app.requestStreets();
  const gnet = ruch ? null : ghostNet(app), ghosts = ghostItems(app, gnet);
  const web = webContext(app), ofPr = web?.t === 'pr';
  const own = ruch || (ghosts.length && !ofPr) ? [] : streetItems(app, web, app.streetLoader.value ?? []);
  const items = ruch ? [] : [...ghosts, ...own];
  stage.streets.set(items, inside, planItems([], links), ghosts.length ? gnet! : undefined);
  stage.areas.web(webEnds(app, items));
  // in Ruch the traffic bands carry the selection themselves (an orange road would read as a write)
  // the calls of a selected estate are context to its web of dependencies: a pale tint, and none under the web's roads
  const covered = sel?.t === 'a' ? stage.streets.covered() : new Set<string>();
  stage.network.highlight(uc ? uc.segs : ruch ? [] : segIds.filter((id) => !covered.has(id)), uc ? uc.lines : ruch ? [] : legacy, !uc && sel?.t === 'a');
  // flows: the layer "Zależności" with "Między osiedlami" on (a flow stop of the walk or a selected flow shows them
  // even when the layer is off), coloured by the owner's plan
  const fs = flowStyle(app);
  const flowsOn = flowsShown(app);
  stage.flows.style(!ruch && !uc && flowsOn, fs.state, fs.selected, (f) => app.plan.state(f.id), links, inside, stage.streets);
  // shared buildings' plinths and banners with the number of estates using them are dependency information: the layer
  // "Zależności" (or the lens "Wspólne") shows them
  if (stage.shared) stage.shared.group.visible = app.layers.deps || app.lens === 'shared';
  const ts = trafficStyle(app);
  stage.traffic.style(ruch, uc ? () => 'dim' : ts.state, uc ? null : ts.selected);
  // the changes of a PR in the plan
  const po = poBefore(app);
  // a refactor's plan is drawn only on "Po" (its ids are the after-world's); a line the drawn world cannot place is skipped
  // "Po": new estates outlined green, the lots moved and deleted buildings leave as empty lots
  const after = po && turn ? afterMarks(turn, po, world) : null;
  stage.after.set(after?.newAreas ?? sp?.newAreas ?? [], after?.empty ?? ex?.empty ?? [], after ? undefined : sp?.areaColors);
  // the plan's lines go on inside the estates to the files behind them, and step back under the selection's own streets
  stage.planChanges.set(turn ? planLinesToDoors(app.turnCtl.mapPlan, (gnet ?? stage.netIdx).net, (path) => pathIds(world).get(path)) : [],
    app.turnCtl.planFocus, items.length > 0 && !ofPr, gnet ?? undefined);
  // "implementuje": along the roads from the implementations to the abstraction, for a selected building only
  const il = ruch ? [] : selectedImplLinks(app);
  stage.abstractions.setLinks(il, idx.bIndex, stage.netIdx?.net ?? null, sel?.t === 'b' ? sel.id : null);
  for (const l of il) {
    const a = idx.abs.byId.get(l.abstractionId);
    const c = a ? styleColor(a, l.style) : COL.sel;
    if (sel?.t !== 'b' || l.from !== sel.id) ring(l.from, c);
    if (sel?.t !== 'b' || l.to !== sel.id) ring(l.to, c);
  }
  if (sel?.t === 'fl') for (const it of items) for (const rid of it.roadIds) { const r = idx.roads.get(rid); if (r) { ring(r.from, COL.caller); ring(r.to, COL.sel); } }
  stage.streets.select(sel?.t === 'st' ? items.find((i) => i.roadIds.includes(sel.id) && (!sel.ids || sel.ids.length === i.roadIds.length))?.id ?? null : null);
  // carts drive only in Ruch: on the plan nothing moves
  stage.carts.setTraffic(uc ? uc.lanes : ruch ? trafficLanes(app, ts.focus, (id) => stage.traffic.laneOf(id)) : []);
  stage.carts.update(0);
  // a turn: changed buildings in the four change colours, ghosts on the provisional sites, the rest dimmed; outside a
  // turn the open PRs stand as scaffolding
  const scaf: number[] = [];
  const strong = new Set<number>();
  // a change of a satellite file tints only its annex (the house keeps its colour, the homestead stays in focus)
  const annexAccent = new Map<string, number>();
  if (turn) {
    const { marks, arrows } = turnMarks(app);
    stage.changes.set(marks, arrows, idx.bIndex);
    // far away, the changes of one estate stand as one badge with the counts (ui/changeClusters.ts)
    app.clusters.set(changeClusters(marks, (m) => {
      const b = m.buildingId ? idx.building(m.buildingId) : undefined;
      // a satellite's change stands on its annex, not on the house: two changes of one homestead are two places
      const an = b && m.annex ? (b.annexes ?? []).find((x) => x.kind === m.annex && x.w > 0) : undefined;
      if (b && an) return { areaId: b.areaId, x: an.x + an.w / 2, z: an.z + an.d / 2 };
      if (b) return { areaId: b.areaId, x: b.x + b.w / 2, z: b.z + b.d / 2 };
      return m.ghost ? { areaId: m.ghost.areaId, x: m.ghost.x + m.ghost.w / 2, z: m.ghost.z + m.ghost.d / 2 } : null;
    }, (areaId) => { const ch = idx.tree.chain(areaId); const e = ch[Math.min(1, ch.length - 1)]; return e ? { id: e.id, rect: e.rect } : null; }));
    const changed = new Set<number>();
    for (const m of marks) {
      const i = bi(m.buildingId);
      if (i === undefined) continue;
      // an annex alone: the house steps back with the rest of the town (only the annex is the change)
      if (m.annex) { annexAccent.set(`${i}:${m.annex}`, CHANGE_STYLE[m.status].color); continue; }
      changed.add(i);
      if (!accent.has(i)) { accent.set(i, CHANGE_STYLE[m.status].color); strong.add(i); }
    }
    // the files at the other ends of the PR's web stay in colour: the reach of the PR is what is not dimmed
    if (!focus && (changed.size || annexAccent.size)) {
      focus = new Set(changed);
      if (ofPr) for (const it of items) for (const rid of it.roadIds) { const r = idx.roads.get(rid); for (const e of r ? [r.from, r.to] : []) { const i = bi(e); if (i !== undefined) focus.add(i); } }
    }
  } else if (sp) {
    stage.changes.set([], [], idx.bIndex);
    app.clusters.set([]);
    for (const [id, c] of sp.accent) { const i = bi(id); if (i !== undefined) { accent.set(i, c); strong.add(i); } }
  } else {
    stage.changes.set([], [], idx.bIndex);
    app.clusters.set([]);
  }
  if (!turn && !sp && app.insights.data) {
    // the construction sites that stand right now (open PRs)
    for (const st of app.insights.shown!.sites) for (const id of st.buildingIds) { const i = bi(id); if (i !== undefined) scaf.push(i); }
  }
  stage.scaffold.set(scaf);
  // work ordered here, as far as Friday got with it: part of the clean map, so not on the town after a PR (another
  // drawing) nor in a review, and without a second crane where the scaffolding of its open PR already stands
  stage.work.set(app.hypothetical || turn ? [] : mapWorkMarks(app.work.byBuilding, bi, new Set(scaf), app.layers));
  // a review keeps one look from opening to sending: the findings stay bubbles with their decision (no pennants)
  stage.markers.pennants([]);
  // the selected resource's yard (its uses are drawn with the conduits above)
  stage.resources.show([], rsel);
  if (rsel) {
    const r = world.resources.find((x) => x.id === rsel);
    for (const id of r?.users ?? []) ring(id, r!.writers.includes(id) ? COL.writer : COL.reader);
  }
  stage.markers.ring(rings);
  const ins = app.insights.data;
  const dim = 0.7;
  // a lens or a PR's review brings its own colours: the zoning steps back to a hint
  const neutral = { color: app.theme.plots[0], mix: 0.75 };
  const quiet = () => neutral;
  const groundOr = (g: { color: number; mix: number } | null) => (g && g.mix > 0 ? { color: g.color, mix: Math.max(g.mix, 0.75) } : neutral);
  const lineage = selectedLineage(app);
  stage.annexes.paint(focus, week ? 0.6 : strong.size || annexAccent.size ? 0.8 : dim, annexAccent, app.theme.name === 'night' ? 0x3a3a3a : 0xcac7c0);
  if (week) {
    // estates tinted by that week's outcome
    stage.buildings.paint(null, focus, accent, 0.6);
    stage.areas.tint((a) => chronicleGround(week.outcome.get(a.id)));
  } else if (strong.size || annexAccent.size) {
    // a turn: the four change colours are the reading; the lens colours step back so they do not compete
    stage.buildings.paint(null, focus, accent, 0.8, strong);
    stage.areas.tint(quiet);
  } else if (lineage) {
    // Ruch, an entity selected: its producers and consumers in colour on the ground
    stage.buildings.paint(app.lens === 'kind' || isInsightLens(app.lens) ? null : (b) => lensColor(b, app.lens), focus, accent, dim);
    stage.areas.tint(lineageTint(app, lineage));
  } else if (ins && isInsightLens(app.lens) && (app.lens !== 'critical' || app.layers.quality)) {
    // "Krytyczność" colours only with the layer "Jakość kodu"; "Koszt agentów" is a lens the owner picks himself
    const work = app.lens === 'agents' ? agentWorkValues(ins.areas) : null;
    const lens = app.lens;
    const estateOf = (areaId: string) => app.insights.estateOfArea(areaId);
    stage.buildings.paint((b) => insightBuildingColor(lens, estateOf(b.areaId), work), focus, accent, dim);
    stage.areas.tint((a) => groundOr(insightGroundColor(lens, estateOf(a.id), work)));
  } else {
    stage.buildings.paint(app.lens === 'kind' || isInsightLens(app.lens) ? null : (b) => lensColor(b, app.lens), focus, accent, dim);
    stage.areas.tint(app.lens === 'kind' ? null : quiet);
  }
  const signs = signItems(app);
  app.signs.set(signs.items, signs.groups);
  app.bubbles.set(bubbleItems(app));
  app.attention.selected = sel && (sel.t === 'a' || sel.t === 'dec' || sel.t === 'site') ? sel.id : null;
  app.attention.set(attentionItems(app));
}

/** Are the flows drawn: the layer "Zależności" with "Między osiedlami" or a selected flow. */
export function flowsShown(app: App): boolean {
  return (app.layers.deps && app.layers.flows) || app.sel?.t === 'fl';
}

/**
 * Map signs: the owner's rules on flows (a seal at the middle of an allowed flagged flow, a barrier across a forbidden
 * one that still exists) and the chronicle's marks (repeat work, trouble). Observations of the agent's work stand on
 * their buildings as violet bubbles.
 */
export function signItems(app: App): { items: Sign[]; groups: SignGroup[] } {
  const idx = app.idx!, world = app.world!, out: Sign[] = [], groups: SignGroup[] = [];
  const turn = app.turnCtl.turn;
  // the seals and barriers of the owner's rules belong to the layer "Zależności" (a selected flow keeps its own)
  if (!turn && app.shown === 'plan' && flowsShown(app)) {
    const all = (app.layers.deps && app.layers.flows);
    for (const f of world.flows) {
      if (!all && f.id !== app.sel?.id) continue;
      const st = app.plan.state(f.id);
      if (st !== 'forbidden' && !(st === 'allowed' && f.flags.length)) continue;
      const m = midpoint(f.points);
      if (!m) continue;
      const rule = app.plan.rule(f);
      const name = `${idx.area(f.fromAreaId)?.name ?? '?'} → ${idx.area(f.toAreaId)?.name ?? '?'}`;
      out.push(st === 'forbidden'
        ? { id: 'fr:' + f.id, x: m.x, y: TILE_H + 0.4, z: m.z, kind: 'barrier', icon: 'barrier', along: [m.dx, m.dz],
          title: `Zakazana zależność ${name}${rule?.note ? ': ' + rule.note : ''} · wciąż ${f.imports} importów`, onPick: () => app.select({ t: 'fl', id: f.id }) }
        : { id: 'fr:' + f.id, x: m.x, y: TILE_H + 0.4, z: m.z, kind: 'seal', icon: 'seal',
          title: `Dopuszczona zależność ${name}${rule?.note ? ': ' + rule.note : ''}`, onPick: () => app.select({ t: 'fl', id: f.id }) });
    }
  }
  const po = poBefore(app);
  if (turn) { const pl = planSigns(app); out.push(...pl.items); groups.push(...pl.groups); }
  // "Po": a label on every estate that exists only after the PR
  if (turn && po) {
    const known = new Set(po.areas.map((a) => a.path));
    for (const a of world.areas) if (a.path && !known.has(a.path)) out.push({ id: 'na:' + a.id, x: a.rect.x + a.rect.w / 2, y: TILE_H + 1.2, z: a.rect.z - 1.5,
      kind: 'plan pl-added new-area', icon: 'area', text: `${a.name} · nowe osiedle`, priority: 2,
      title: `${a.name}: osiedle, które powstaje w tej propozycji`, onPick: () => app.select({ t: 'a', id: a.id }) });
  }
  // "one gate": a small tag at each gate of the estate in focus
  const gf = gateFocus(app);
  for (const l of gf?.links ?? []) out.push({ id: 'gt:' + l.gate.id, x: l.gate.x, y: TILE_H + 1.6, z: l.gate.z, kind: 'gate-tag' + (gf!.isNew ? ' new' : ''), icon: '', priority: 1,
    text: `brama: ${gateLabel(l.gate.name)}`, title: `Droga z zewnątrz przez rzekę do tego osiedla: brama ${l.gate.name}`, onPick: () => app.select({ t: 'g', id: l.gate.id }) });
  // Ruch, a bridge selected: at its bridgeheads the way requests and responses go, in their band colours
  if (app.shown === 'ruch' && app.sel?.t === 'br') {
    const br = idx.bridges.get(app.sel.id), traffic = app.stage.traffic;
    if (br?.segmentId && traffic) {
      for (const kind of ['request', 'response'] as const) {
        const e = traffic.entry(br.segmentId, kind);
        if (!e) continue;
        out.push({ id: 'tt:' + kind, x: e.at[0], y: TILE_H + 0.8, z: e.at[1], kind: 'trtag tr-' + kind, icon: '', priority: 1,
          text: kind === 'request' ? 'żądania' : 'odpowiedzi', arrow: e.dir, arrowFirst: kind === 'response',
          title: kind === 'request' ? 'Żądania jadą w stronę strzałki (do osiedla, które je obsługuje)' : 'Odpowiedzi wracają w stronę strzałki (do osiedla, które zapytało)' });
      }
    }
  }
  const week = app.chronicle.view();
  // the chronicle's marks (trouble, repeat work) are the agents' record: layer "Praca agentów"; the ground keeps the outcome
  if (week && app.layers.agents) {
    for (const [areaId, o] of week.outcome) {
      const a = idx.area(areaId);
      if (!a) continue;
      const rep = week.repeat.has(areaId);
      // the ground carries the outcome; only trouble (and repeat work when compared) gets a mark of its own
      if (o !== 'trouble' && !rep) continue;
      const c = week.counts.get(areaId);
      const tally = c ? ` (PR: ${c.trouble} z kłopotami, ${c.rework} z poprawkami, ${c.clean} czysto)` : '';
      out.push({ id: 'ch:' + areaId, x: a.rect.x + a.rect.w / 2, y: TILE_H + 2, z: a.rect.z + a.rect.d / 2, kind: rep ? 'repeat' + (o === 'trouble' ? ' trouble' : '') : 'trouble',
        icon: rep ? 'repeat' : 'alert', text: rep ? 'znowu' : undefined,
        title: `${a.name}: ${o === 'trouble' ? 'kłopoty w tym tygodniu' : o === 'rework' ? 'poprawki' : 'czysto'}${tally}${rep ? ' · budowane też tydzień wcześniej' : ''}`, onPick: () => app.select({ t: 'a', id: areaId }) });
    }
  }
  out.push(...useCaseSigns(app));
  return { items: out, groups };
}

const GLYPH = { added: '+', deleted: '−', modified: '✎', renamed: '↷' } as const;

/**
 * Signs of a PR's plan changes: an icon in the change colour at the middle of every new, removed or changed
 * dependency and resource use, and a sign at the gate of every new, changed or removed endpoint. Only the worst
 * warnings (3, on a phone 2) carry their reason as a red pill, beside the estates they name; the others are a small red
 * mark, and one "+N ostrzeżeń" pill opens the PR card's warnings. The endpoints of one bridge collapse into one badge
 * at far zoom, resource uses close together too. A pick flies to the line (or opens the gate).
 */
export function planSigns(app: App): { items: Sign[]; groups: SignGroup[] } {
  const p: PlanChanges | null | undefined = app.turnCtl.mapPlan;
  if (!p || p.basis === 'unavailable') return { items: [], groups: [] };
  const idx = app.idx!, out: Sign[] = [], groups: SignGroup[] = [];
  const name = (id: string) => idx.area(id)?.name ?? id;
  const focus = app.turnCtl.planFocus;
  // the warning pills keep off the estates (their buildings are the subject) where there is room beside them
  const estates = app.world!.areas.filter((a) => a.depth === 1 || (a.depth === 0 && !app.world!.areas.some((c) => c.parentId === a.id))).map((a) => a.rect);
  const pills = warningPills(p, app.compact ? WARN_PILLS_SMALL : WARN_PILLS);
  let last: Sign | null = null;
  p.dependencies.forEach((d, i) => {
    const m = midpoint(d.points);
    if (!m) return;
    const warn = isWarning(d), forbidden = isForbidden(d), st = planShown(d.status), key = `d${i}`;
    const pill = warn && (pills.shown.has(key) || focus === key);
    const flags = worstFlags(d.flags).map((f) => PLAN_FLAG_TEXT[f]);
    const s: Sign = { id: 'pd:' + i, x: m.x, y: TILE_H + 0.6, z: m.z,
      kind: `plan pl-${st}${pill ? ' warn' : warn ? ' warn-mini' : ''}${forbidden ? ' forbidden' : ''}${focus === key ? ' focus' : ''}`,
      icon: forbidden ? 'barrier' : warn ? 'alert' : 'flow', priority: pill ? (forbidden ? 3 : 2) : 0,
      text: pill ? `${name(d.fromAreaId)} → ${name(d.toAreaId)}: ${flags[0] ?? ''}` : warn ? undefined : GLYPH[st],
      clear: pill ? estates : undefined,
      title: dependencySentence(d, name), onPick: () => app.turnCtl.openDependency(i) };
    if (pill) last = s;
    out.push(s);
  });
  p.resources.forEach((r, i) => {
    const m = midpoint(r.points), rs = app.world!.resources.find((x) => x.id === r.resourceId);
    const at = m ?? (rs ? { x: rs.x + rs.w / 2, z: rs.z + rs.d / 2 } : null);
    if (!at) return;
    const warn = r.status === 'added' && r.flags.includes('bypass'), st = planShown(r.status), key = `r${i}`;
    const pill = warn && (pills.shown.has(key) || focus === key);
    const s: Sign = { id: 'pr:' + i, x: at.x, y: TILE_H + 0.6, z: at.z,
      kind: `plan pl-${st}${pill ? ' warn' : warn ? ' warn-mini' : ''}${focus === key ? ' focus' : ''}`, icon: warn ? 'alert' : 'entity', priority: pill ? 2 : 0,
      text: pill ? `${r.name}: na skróty` : warn ? undefined : GLYPH[st], title: resourceSentence(r, name(r.areaId)),
      clear: pill ? estates : undefined,
      // resource uses close together on screen collapse into one badge
      group: warn ? undefined : 'res', status: st,
      onPick: m ? () => app.turnCtl.focusPlan(key) : rs ? () => app.select({ t: 'rs', id: rs.id }) : null };
    if (pill) last = s;
    out.push(s);
  });
  groups.push({ id: 'res', icon: 'entity', label: 'Użycia zasobów', rect: null });
  if (pills.rest) {
    const l = last as Sign | null;
    const n = pills.rest;
    // stands with the last warning pill (it steps aside below it)
    out.push({ id: 'pw:more', x: l?.x ?? 0, y: l?.y ?? TILE_H, z: l?.z ?? 0, kind: 'plan warn-more', icon: 'alert', priority: 1.5, text: moreWarningsText(n),
      clear: l?.clear, title: `${moreWarningsText(n)} planu: wszystkie w karcie PR`, onPick: () => app.turnCtl.showWarnings() });
  }
  // endpoints: one group per bridge (or gate); spread along the bridge when they have no gate of their own
  const atBridge = new Map<string, number>(), perBridge = new Map<string, number>();
  const bridgeOf = (e: PlanChanges['endpoints'][number]) => e.bridgeId ?? (e.gateId ? idx.gates.get(e.gateId)?.bridgeId ?? null : null);
  for (const e of p.endpoints) if (!e.gateId && e.bridgeId) perBridge.set(e.bridgeId, (perBridge.get(e.bridgeId) ?? 0) + 1);
  const grouped = new Set<string>();
  p.endpoints.forEach((e, i) => {
    const g = e.gateId ? idx.gates.get(e.gateId) : undefined;
    const br = !g && e.bridgeId ? idx.bridges.get(e.bridgeId) : undefined;
    const b = !g && !br && e.buildingId ? idx.building(e.buildingId) : undefined;
    let at: { x: number; z: number } | null = null;
    if (g) at = { x: g.x, z: g.z };
    else if (br) { const k = atBridge.get(br.id) ?? 0; atBridge.set(br.id, k + 1); at = pointAt(br.points, (k + 1) / ((perBridge.get(br.id) ?? 1) + 1)); }
    else if (b) at = { x: b.x + b.w / 2, z: b.z + b.d / 2 };
    if (!at) return;
    const st = planShown(e.status);
    const gid = bridgeOf(e) ?? e.gateId;
    if (gid && !grouped.has(gid)) {
      grouped.add(gid);
      const bridge = idx.bridges.get(gid);
      const pts = bridge ? bridge.points : g ? [[g.x, g.z] as [number, number]] : [];
      const xs = pts.map((q) => q[0]), zs = pts.map((q) => q[1]), pad = bridge ? bridge.width : 6;
      groups.push({ id: 'ep:' + gid, icon: 'gate', label: bridge ? `Furtki na moście ${bridge.name}` : `Furtki w bramie ${g?.name ?? ''}`,
        rect: pts.length ? { x: Math.min(...xs) - pad, z: Math.min(...zs) - pad, w: Math.max(...xs) - Math.min(...xs) + 2 * pad, d: Math.max(...zs) - Math.min(...zs) + 2 * pad } : null });
    }
    out.push({ id: 'pe:' + i, x: at.x, y: TILE_H + 3.2, z: at.z, kind: `plan ep pl-${st}`, icon: 'gate', text: `${GLYPH[st]} ${e.method}`,
      group: gid ? 'ep:' + gid : undefined, status: st,
      title: endpointSentence(e), onPick: g ? () => app.select({ t: 'g', id: g.id }) : null });
  });
  return { items: out, groups };
}

function shapeFocus(s: Shape, ring: (id: string, c: number) => void, bi: (id: string) => number | undefined): Set<number> {
  const focus = new Set<number>();
  for (const w of s.writers) ring(w, COL.writer);
  for (const r of s.readers) ring(r, COL.reader);
  for (const u of s.users) ring(u, COL.user);
  for (const id of [...s.writers, ...s.readers, ...s.users]) { const i = bi(id); if (i !== undefined) focus.add(i); }
  return focus;
}

export function bubbleItems(app: App): BubbleData[] {
  const idx = app.idx!, world = app.world!, turn = app.turnCtl.turn;
  const out: BubbleData[] = [];
  const at = (bid: string) => {
    const b = idx.building(bid);
    return b ? { x: b.x + b.w / 2, y: TILE_H + modelTop(b) + 1.2, z: b.z + b.d / 2, cityId: b.cityId, areaChain: idx.tree.chain(b.areaId).map((a) => a.id) } : null;
  };
  // a smell located on areas (a tangle of estates) stands over the middle of its first estate
  const atArea = (aid: string) => {
    const ar = idx.area(aid);
    return ar ? { x: ar.rect.x + ar.rect.w / 2, y: TILE_H + 5, z: ar.rect.z + ar.rect.d / 2, cityId: ar.cityId, areaChain: idx.tree.chain(ar.id).map((x) => x.id) } : null;
  };
  if (!turn) {
    const budget = !!app.insights.data;
    const sel = app.sel;
    // code smells belong to the layer "Jakość kodu"; without it only a selected smell stands (its card is open)
    if (!app.layers.quality) {
      const s = sel?.t === 'sm' ? world.smells.find((x) => x.id === sel.id) : undefined;
      const a = s ? (s.buildingIds[0] ? at(s.buildingIds[0]) : s.areaIds[0] ? atArea(s.areaIds[0]) : null) : null;
      if (s && a) out.push({ id: 'sm:' + s.id, anchorKey: s.buildingIds[0] ? 'b:' + s.buildingIds[0] : 'a:' + s.areaIds[0], ...a, severity: s.severity,
        ref: { type: 'smell', id: s.id }, kind: s.kind, title: s.title, state: 'smell', compact: false, quiet: s.severity !== 'bad', closeOnly: false });
      return out;
    }
    // with the owner's view, a smell bubble shows only close up, or when its estate (or a building in it) is selected
    const selEstate = budget && sel ? (sel.t === 'a' ? app.insights.estateOfArea(sel.id)?.areaId ?? sel.id
      : sel.t === 'b' ? app.insights.estateOfBuilding(sel.id)?.areaId ?? null : null) : null;
    const related = (s: (typeof world.smells)[number]) => {
      if (!sel) return false;
      if (sel.t === 'sm') return sel.id === s.id;
      if (sel.t === 'b' && s.buildingIds.includes(sel.id)) return true;
      if (sel.t === 'a' && s.areaIds.some((x) => idx.tree.contains(sel.id, x) || idx.tree.contains(x, sel.id))) return true;
      if (!selEstate) return false;
      return s.buildingIds.some((b) => idx.tree.contains(selEstate, idx.areaOf(b))) || s.areaIds.some((x) => idx.tree.contains(selEstate, x));
    };
    for (const s of world.smells) {
      const onArea = !s.buildingIds.length && s.areaIds.length > 0;
      const a = s.buildingIds[0] ? at(s.buildingIds[0]) : onArea ? atArea(s.areaIds[0]) : null;
      if (!a) continue;
      out.push({ id: 'sm:' + s.id, anchorKey: onArea ? 'a:' + s.areaIds[0] : 'b:' + s.buildingIds[0], ...a, severity: s.severity, ref: { type: 'smell', id: s.id },
        kind: s.kind, title: s.title, state: 'smell',
        // with a selection only its own smell keeps the title; the rest shrink to icons so they do not bury the map
        compact: budget ? !!app.sel && !related(s) : !!app.sel && !(app.sel.t === 'sm' && app.sel.id === s.id) && !(app.sel.t === 'b' && s.buildingIds.includes(app.sel.id))
          && !(app.sel.t === 'a' && s.areaIds.some((x) => idx.tree.contains(x, (app.sel as { id: string }).id) || idx.tree.contains((app.sel as { id: string }).id, x))),
        quiet: s.severity !== 'bad', closeOnly: budget ? !related(s) : s.severity !== 'bad' && !onArea, strictClose: budget });
    }
    return out;
  }
  // events in data-only files have no building: their bubble stands over the north wall of their city
  const loose = turn.events.filter((e) => !(e.buildingId && idx.building(e.buildingId)) && e.cityId && idx.cities.get(e.cityId));
  const selEv = app.sel?.t === 'ev' ? app.sel.id : null;
  for (const e of turn.events) {
    // review findings are the owner's steps; observations and refuted findings wait for the layer "Praca agentów", the
    // code smells of the changed buildings for "Jakość kodu" (a quiet bubble: no decision is needed)
    if (!turnEventShown(e, app.layers, selEv)) continue;
    let a = e.buildingId ? at(e.buildingId) : null;
    if (!a && loose.includes(e)) {
      const c = idx.cities.get(e.cityId!)!, k = loose.filter((x) => x.cityId === e.cityId).indexOf(e), n = loose.filter((x) => x.cityId === e.cityId).length;
      a = { x: c.rect.x + c.rect.w * (0.5 + (k - (n - 1) / 2) * 0.06), y: WALL_H + 3, z: c.rect.z, cityId: c.id, areaChain: [] };
    }
    if (!a) continue;
    const d = turn.decisions[e.id];
    const agent = e.source === 'agent';
    const gate = e.buildingId ? idx.gateForLine(e.buildingId, e.line) : undefined;
    const pos = gate ? { x: gate.x, y: WALL_H + 7, z: gate.z } : a;
    out.push({
      id: 'ev:' + e.id, anchorKey: gate ? 'g:' + gate.id : 'b:' + (e.buildingId ?? 'e:' + e.id), ...a, ...pos,
      severity: e.severity, ref: { type: 'event', id: e.id }, kind: agent ? 'agent' : e.kind, title: e.title,
      // observations of the agent's work: a quiet violet marker, never an open finding
      state: agent ? 'agent' : d ?? (e.verdict === 'refuted' ? 'refuted' : e.source === 'smell' ? 'smell' : 'open'), compact: false,
      quiet: agent || !!d || e.verdict === 'refuted' || e.source === 'smell',
    });
  }
  return out;
}

/**
 * Attention markers: assessed buildings with waiting proposals, owner decisions, PRs with a problem, PRs being worked on (calmer), and with the layer "Jakość kodu"
 * the ranked estates by level. Hidden while a PR's review or the chronicle is open.
 */
export function attentionItems(app: App): Marker[] {
  const ins = app.insights.shown, idx = app.idx!;
  // a process on the map keeps its own numbered stops alone (the insight markers carry numbers too)
  if (app.turnCtl.turn || app.prefab.open || app.chronicle.shown || app.usecases?.shown || app.split?.open || app.expand?.open) return [];
  const out: Marker[] = [];
  // assessed buildings: how many proposals and cleanups still wait for a decision
  for (const m of app.marks.items) {
    const b = m.open ? idx.building(m.buildingId) : undefined;
    if (!b) continue;
    out.push({ id: 'as:' + b.id, kind: 'assess', x: b.x + b.w / 2, y: TILE_H + modelTop(b) + 1, z: b.z + b.d / 2, sel: { t: 'b', id: b.id }, tag: String(m.open), stale: m.atHead === false,
      label: `${b.name}: do decyzji po ocenie refaktoru: ${m.open} (propozycje ${m.options}, porządki ${m.cleanups})${m.atHead === false ? ' · plik zmienił się po ocenie' : ''}` });
  }
  if (!ins) return out;
  // the biggest group of the buildings, by district, so a marker does not land between two cities
  const ptOf = (bids: string[]) => clusterPoint(bids.map((id) => idx.building(id)).filter((b): b is NonNullable<typeof b> => !!b),
    (b) => idx.tree.district(b.areaId)?.id ?? b.cityId);
  const areaPt = (aids: string[]) => {
    const rs = aids.map((id) => idx.area(id)?.rect).filter((r): r is NonNullable<typeof r> => !!r);
    return rs.length ? { x: rs.reduce((s, r) => s + r.x + r.w / 2, 0) / rs.length, z: rs.reduce((s, r) => s + r.z + r.d / 2, 0) / rs.length } : null;
  };
  const decs: Marker[] = [];
  for (const d of ins.decisions) {
    let p = ptOf(d.buildingIds) ?? areaPt(d.areaIds);
    let y = TILE_H + 9;
    const city = idx.cities.get(idx.building(d.buildingIds[0])?.cityId ?? idx.area(d.areaIds[0])?.cityId ?? d.cityIds[0] ?? '');
    if (!p) {
      // a decision about an issue without a PR stands above its city's north wall, next to the city name
      const c = d.cityIds.map((id) => idx.cities.get(id)).find(Boolean);
      if (c) { p = { x: c.rect.x + c.rect.w / 2, z: c.rect.z }; y = WALL_H + 4; }
    }
    if (!p) continue;
    decs.push({ id: 'dec:' + d.id, kind: 'decision', ...p, y, sel: { t: 'dec', id: d.id }, foreign: d.foreign, label: `${d.foreign ? 'Cudze' : 'Czeka na Ciebie'}: ${d.question}`, wideRect: city?.rect });
  }
  // several decisions about the same place (often a city's north wall) stand as one gold marker with their count
  for (const g of [...groupByPlace(decs.filter((m) => !m.foreign)), ...groupByPlace(decs.filter((m) => m.foreign))]) {
    if (g.length === 1) { out.push(g[0]); continue; }
    out.push({ ...g[0], id: 'decg:' + g.map((m) => m.sel.id).join(','), label: decisionGroupLabel(g.length),
      group: g.map((m) => ({ sel: m.sel, label: m.label.replace(/^(Czeka na Ciebie|Cudze): /, '') })) });
  }
  const layers = app.layers;
  ins.ranking.forEach((areaId, i) => {
    const a = idx.area(areaId), ai = app.insights.byArea.get(areaId);
    if (!a || !ai) return;
    const kind = levelMarker(ai.level);
    if (!kind || !markerShown(kind, layers)) return;
    // the estate's sign stands at its front (south) edge: names sit at the back edge or the middle, and decisions
    // and sites stand over their buildings inside, so the three rarely meet
    out.push({ id: 'a:' + areaId, kind, x: a.rect.x + a.rect.w / 2, y: TILE_H + 4, z: a.rect.z + a.rect.d * 0.85, sel: { t: 'a', id: areaId }, rank: i + 1,
      label: `${i + 1}. ${a.name} · ${ai.level === 'critical' ? 'krytyczne' : 'złe'} · wynik ${ai.score}${ai.reasons[0] ? ' · ' + ai.reasons[0] : ''}`, rect: a.rect });
  });
  for (const st of ins.sites) {
    const p = ptOf(st.buildingIds) ?? areaPt(st.areaIds);
    if (!p) continue;
    const info = SITE_STATUS[st.status];
    // a problem (the owner must act) is a strong badge; work going on is a small calm one
    const work = st.foreign || siteFamily(st.status) === 'work';
    out.push({ id: 'site:' + st.prId, kind: work ? 'work' : 'site', ...p, y: TILE_H + 6, sel: { t: 'site', id: st.prId }, status: st.status, foreign: st.foreign,
      tag: st.number !== null ? '#' + st.number : undefined, label: `${st.foreign ? 'Cudzy PR' : work ? 'W toku' : 'Plac budowy'} ${st.number !== null ? '#' + st.number + ' ' : ''}${st.title} · ${info.label}` });
  }
  for (const ai of ins.areas) {
    if (ai.level !== 'watch' || !markerShown('watch', layers)) continue;
    const a = idx.area(ai.areaId);
    if (!a) continue;
    out.push({ id: 'a:' + a.id, kind: 'watch', x: a.rect.x + a.rect.w / 2, y: TILE_H + 3, z: a.rect.z + a.rect.d * 0.85, sel: { t: 'a', id: a.id },
      label: `${a.name} · do obserwacji · wynik ${ai.score}`, rect: a.rect, minPx: 70 });
  }
  return out;
}
