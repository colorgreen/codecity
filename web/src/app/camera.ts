// Camera targets for selections and the preset views.
import type { App } from './app';
import type { Sel } from './state';
import { PITCH_MAX } from '../camera/rig';
import { modelScale, modelTop } from '../logic/kinds';

/** Screen rectangle not covered by the HUD, panel or turn bar, assuming the panel state after the fly. */
function freeRect(app: App, W: number, H: number): { x0: number; y0: number; x1: number; y1: number } {
  const narrow = W <= 760;
  const turn = app.turnCtl.turn;
  const touring = app.tour.walking;
  const fullPanel = touring ? app.tour.panelWanted : app.sel !== null || (!!turn && !app.turnCtl.panelDismissed && !narrow);
  const bottomOf = (sel: string) => { const el = document.querySelector<HTMLElement>(sel); return el && !el.hidden ? el.getBoundingClientRect().bottom : 0; };
  let y0 = Math.max(bottomOf('.topbar'), 60) + 8, y1 = H - 10, x1 = W;
  // the selection bar shows for every selection (the walk's card and the chronicle take its place); its height is
  // known once it has been laid out
  const bar = document.querySelector<HTMLElement>(touring ? '.tour-card' : app.chronicle.open ? '.chronicle' : '.selbar');
  const barH = touring || app.chronicle.open ? (bar && !bar.hidden ? bar.offsetHeight + 8 : 0) : app.sel ? Math.max(bar && !bar.hidden ? bar.offsetHeight : 0, narrow ? 120 : 96) : 0;
  // the owner's "Gdzie patrzeć" panel covers the left edge on wide screens (hidden during the walk)
  const where = document.querySelector<HTMLElement>('.where');
  const wr = where && !where.hidden ? where.getBoundingClientRect() : null;
  const x0 = !narrow && wr && wr.width > 0 ? wr.right + 8 : 0;
  if (narrow) {
    if (turn) y0 = Math.max(y0, bottomOf('.turnbar') + 8 || y0 + 110);
    y1 = app.sel ? H - 64 - barH - 8 : fullPanel ? H * 0.48 : H - 72;
  } else {
    if (fullPanel) x1 = W - 416;
    y1 = H - 10 - (turn ? 110 : 0) - (barH ? barH + 8 : 0);
  }
  if (y1 - y0 < 120) y1 = y0 + 120;
  return { x0, y0, x1, y1 };
}

/** The whole land, framed into the part of the screen the panels leave free. */
export function homeView(app: App) {
  const rig = app.stage.rig, h = rig.home();
  const el = app.stage.renderer.domElement;
  const W = el.clientWidth || 1, H = el.clientHeight || 1;
  const where = document.querySelector<HTMLElement>('.where');
  const left = W > 760 && where && !where.hidden ? where.getBoundingClientRect().right + 8 : 0;
  if (!left) return h;
  const free = Math.max(0.4, (W - left) / W);
  const r = h.r / Math.max(free, 0.62);
  const tanHalf = Math.tan((app.stage.camera.fov * Math.PI) / 360);
  const vw = 2 * r * tanHalf * (W / H);
  // move the target left so the land's middle sits in the middle of the free part (yaw 0: screen x = world x)
  return { ...h, r, tx: h.tx - (left / 2 / W) * vw };
}

export function flyToBox(app: App, minX: number, minZ: number, maxX: number, maxZ: number, minR = 60, yawTo?: number): void {
  const rig = app.stage.rig;
  const el = app.stage.renderer.domElement;
  const W = el.clientWidth || 1, H = el.clientHeight || 1;
  const narrow = W <= 760;
  const f = freeRect(app, W, H);
  const tanHalf = Math.tan((app.stage.camera.fov * Math.PI) / 360);
  const wX = maxX - minX, wZ = maxZ - minZ;
  const fw = f.x1 - f.x0, fh = f.y1 - f.y0;
  // on a portrait screen turn a wide site so its long side runs up the screen
  let yaw = yawTo !== undefined ? rig.cur.yaw + Math.atan2(Math.sin(yawTo - rig.cur.yaw), Math.cos(yawTo - rig.cur.yaw)) : rig.goal.yaw;
  if (yawTo === undefined && narrow && fw / fh < 1 && wX > wZ * 1.4 && wX > 60) yaw = nearestYaw(yaw, Math.PI / 2);
  const cy = Math.abs(Math.cos(yaw)), sy = Math.abs(Math.sin(yaw));
  const hor = cy * wX + sy * wZ, ver = sy * wX + cy * wZ;
  const pitch = rig.cur.pitch < 0.35 ? rig.cur.pitch : Math.min(Math.max(rig.cur.pitch, 0.6), 1.1);
  const fitW = (hor * 1.15) / (2 * tanHalf * (fw / H));
  const fitH = (ver * 1.15 * Math.max(0.55, Math.cos(pitch))) / (2 * tanHalf * (fh / H));
  const r = Math.min(rig.maxR, Math.max(minR * (narrow ? 1.6 : 1), fitW, fitH));
  let tx = (minX + maxX) / 2, tz = (minZ + maxZ) / 2;
  const fx = -Math.sin(yaw), fz = -Math.cos(yaw), rx = Math.cos(yaw), rz = -Math.sin(yaw);
  const vh = 2 * r * tanHalf, vw = vh * (W / H);
  // move the target so the box lands in the middle of the free rectangle
  const dx = (W / 2 - (f.x0 + f.x1) / 2) / W * vw;
  const dy = (H / 2 - (f.y0 + f.y1) / 2) / H * (vh / Math.max(0.4, Math.cos(pitch)));
  tx += rx * dx - fx * dy;
  tz += rz * dx - fz * dy;
  rig.flyTo({ tx, tz, r, pitch, yaw }, app.reduced);
  app.stage.wake();
}

/** The yaw closest to `cur` among base + k * PI. */
function nearestYaw(cur: number, base: number): number {
  const k = Math.round((cur - base) / Math.PI);
  return base + k * Math.PI;
}

function boxOf(points: { x: number; z: number }[]): [number, number, number, number] | null {
  if (!points.length) return null;
  const xs = points.map((p) => p.x), zs = points.map((p) => p.z);
  return [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)];
}

export function anchorsOf(app: App, sel: Sel): { x: number; z: number }[] {
  const idx = app.idx!;
  const bpts = (ids: (string | null | undefined)[]) => ids.map((id) => idx.building(id)).filter((b) => !!b)
    .flatMap((b) => [{ x: b!.x, z: b!.z }, { x: b!.x + b!.w, z: b!.z + b!.d }]);
  switch (sel.t) {
    case 'b': return bpts([sel.id]);
    case 'g': { const g = idx.gates.get(sel.id); return g ? [{ x: g.x - 8, z: g.z - 8 }, { x: g.x + 8, z: g.z + 8 }] : []; }
    case 'ep': { const e = idx.endpoints.get(sel.id); return e ? [{ x: e.gate.x - 8, z: e.gate.z - 8 }, { x: e.gate.x + 8, z: e.gate.z + 8 }] : []; }
    case 'r': { const r = idx.route(sel.id); return r ? r.points.map(([x, z]) => ({ x, z })) : []; }
    case 'a': { const a = idx.area(sel.id); return a ? [{ x: a.rect.x, z: a.rect.z }, { x: a.rect.x + a.rect.w, z: a.rect.z + a.rect.d }] : []; }
    case 'st': return bpts((sel.ids ?? [sel.id]).flatMap((id) => { const r = idx.roads.get(id); return r ? [r.from, r.to] : []; }));
    case 'sh': { const s = idx.shapes.get(sel.id); return s ? bpts([...s.users, ...s.writers, ...s.readers]) : []; }
    case 'sm': {
      const s = app.world!.smells.find((x) => x.id === sel.id);
      if (!s) return [];
      if (!s.buildingIds.length) return s.areaIds.flatMap((id) => anchorsOf(app, { t: 'a', id }));
      return bpts(s.buildingIds.slice(0, 1));
    }
    case 'fl': { const f = app.world!.flows.find((x) => x.id === sel.id); return f ? f.points.map(([x, z]) => ({ x, z })) : []; }
    case 'ev': {
      const e = app.turnCtl.turn?.events.find((x) => x.id === sel.id);
      if (!e) return [];
      if (!e.buildingId) return (e.shapeIds ?? []).flatMap((id) => anchorsOf(app, { t: 'sh', id }));
      const g = idx.gateForLine(e.buildingId, e.line);
      return g ? [{ x: g.x - 8, z: g.z - 8 }, { x: g.x + 8, z: g.z + 8 }] : bpts([e.buildingId]);
    }
    case 'dec': case 'site': {
      const ins = app.insights;
      const d = sel.t === 'dec' ? ins.decisions.get(sel.id) : undefined, st = sel.t === 'site' ? ins.sites.get(sel.id) : undefined;
      const bids = d?.buildingIds ?? st?.buildingIds ?? [];
      const pts = bpts(bids);
      if (pts.length) return pts;
      const areas = (d?.areaIds ?? st?.areaIds ?? []).flatMap((id) => anchorsOf(app, { t: 'a', id }));
      if (areas.length) return areas;
      const c = (d?.cityIds ?? []).map((id) => idx.cities.get(id)).find(Boolean);
      return c ? [{ x: c.rect.x, z: c.rect.z }, { x: c.rect.x + c.rect.w, z: c.rect.z + c.rect.d }] : [];
    }
    case 'grp': return (sel.ids ?? []).flatMap((ref) => {
      const [t, id] = [ref.slice(0, ref.indexOf(':')), ref.slice(ref.indexOf(':') + 1)];
      return anchorsOf(app, { t: t === 'event' ? 'ev' : 'sm', id });
    });
  }
}

export function flyToSel(app: App, sel: Sel): void {
  const box = boxOf(anchorsOf(app, sel));
  if (!box) return;
  // look at a gate from outside the wall
  const gate = sel.t === 'g' ? app.idx!.gates.get(sel.id) : sel.t === 'ep' ? app.idx!.endpoints.get(sel.id)?.gate : undefined;
  const yaw = gate ? { N: Math.PI, S: 0, E: Math.PI / 2, W: -Math.PI / 2 }[gate.side] : undefined;
    // buildings are at most a few metres tall now: a building fly-to only needs a close view that still shows its
  // neighbours; a tall landmark asks for a bit more distance
  const b = sel.t === 'b' ? app.idx!.building(sel.id) : null;
  const near = b ? Math.max(42, modelTop(b) * 4.5) : 52;
  const tangle = sel.t === 'sm' && !app.world!.smells.find((x) => x.id === sel.id)?.buildingIds.length;
  flyToBox(app, ...box, (sel.t === 'b' || sel.t === 'ev' || sel.t === 'sm') && !tangle ? near : sel.t === 'a' || tangle ? 40 : sel.t === 'dec' || sel.t === 'site' ? 80 : 85, yaw);
}

export const PRESETS = {
  land(app: App) { app.stage.rig.flyTo(homeView(app), app.reduced); },
  plan(app: App) {
    const h = app.stage.rig.home();
    app.stage.rig.flyTo({ ...h, tz: h.tz - h.r * 0.04, pitch: 0, yaw: 0, r: h.r * 1.05 }, app.reduced);
  },
  iso(app: App) {
    const h = app.stage.rig.home();
    app.stage.rig.flyTo({ ...h, yaw: Math.PI / 4, pitch: 0.96, r: h.r * 0.95 }, app.reduced);
  },
  street(app: App) {
    const rig = app.stage.rig;
    const a = app.sel ? boxOf(anchorsOf(app, app.sel)) : null;
    const tx = a ? (a[0] + a[2]) / 2 : rig.cur.tx, tz = a ? (a[1] + a[3]) / 2 : rig.cur.tz;
    // stand a few lots away from the selected building, eyes at about a third of its height (2.2 m at least)
    const b = app.sel?.t === 'b' ? app.idx?.building(app.sel.id) : null;
    const r = b ? Math.min(40, Math.max(20, modelScale(b) * 6)) : 34;
    const eye = b ? Math.max(2.2, modelTop(b) * 0.35) : 2.6;
    rig.flyTo({ tx, tz, r, pitch: Math.min(PITCH_MAX - 0.05, Math.acos(Math.min(1, eye / r))) }, app.reduced);
  },
  north(app: App) { app.stage.rig.flyTo({ yaw: 0 }, app.reduced); },
};
