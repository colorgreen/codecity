// Camera targets for selections and the preset views.
import type { App } from './app';
import { lineageOf } from '../logic/traffic';
import type { Sel } from './state';
import * as THREE from 'three';
import { PITCH_MAX, type View } from '../camera/rig';
import { freeArea, type Box } from '../logic/layout';
import { modelScale, modelTop } from '../logic/kinds';
import { visibleMapWidth } from '../ui/dom';

/** UI that docks to a screen edge and covers the map (the top bar, the cards, the sheets, the bars). */
const DOCKED = ['.topbar', '.ctxbar', '.where', '.wh-chips', '.panel', '.selbar', '.tour-card', '.chronicle', '.matrix'];

/** Screen rectangle not covered by the docked UI as it is laid out now (cards are laid out before the camera flies). */
function freeRect(app: App, W: number, H: number): Box {
  const boxes: Box[] = [];
  // wide screens: the canvas is the middle of the frame, the boxes come in window coordinates
  const c = app.stage.renderer.domElement.getBoundingClientRect();
  for (const sel of DOCKED) {
    for (const el of document.querySelectorAll<HTMLElement>(sel)) {
      if (el.hidden || el.closest('[hidden]')) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4 || getComputedStyle(el).display === 'none') continue;
      boxes.push({ x0: r.left - c.left, y0: r.top - c.top, x1: r.right - c.left, y1: r.bottom - c.top });
    }
  }
  // the card covers the right side of the map: the free part is looked for in what it leaves visible
  const f = freeArea(Math.min(W, visibleMapWidth(app.stage.renderer.domElement)), H, boxes);
  // phones, the top bar alone: keep a little air under it
  if (app.compact && f.y0 < 60) f.y0 = Math.min(f.y1 - 120, 60);
  return f;
}

/** A view whose target stands in the middle of the visible map, not of the canvas (part of which lies under the card). */
export function centred(app: App, v: View): View {
  const el = app.stage.renderer.domElement;
  const hidden = (el.clientWidth || 1) - visibleMapWidth(el);
  if (hidden < 1) return v;
  const dx = (hidden / 2 / (el.clientHeight || 1)) * 2 * v.r * Math.tan((app.stage.camera.fov * Math.PI) / 360);
  return { ...v, tx: v.tx + Math.cos(v.yaw) * dx, tz: v.tz - Math.sin(v.yaw) * dx };
}

/** The whole land as the rig frames it, for the visible part of the map (not yet centred in it). */
function homeOf(app: App): View {
  const el = app.stage.renderer.domElement;
  return app.stage.rig.home(visibleMapWidth(el) / (el.clientHeight || 1));
}

/** The whole land, framed into the part of the screen the panels leave free. */
export function homeView(app: App) {
  app.stage.resize();
  const h = homeOf(app);
  const el = app.stage.renderer.domElement;
  const W = el.clientWidth || 1, H = el.clientHeight || 1;
  if (app.compact) {
    const b = app.world?.bounds;
    if (!b) return h;
    // a phone in portrait: a wide land turns so its long side runs up the screen (west at the top)
    const f = freeRect(app, W, H);
    const wide = b.maxX - b.minX > (b.maxZ - b.minZ) * 1.5 && (f.x1 - f.x0) / (f.y1 - f.y0) < 0.8;
    return viewForBox(app, b.minX, b.minZ, b.maxX, b.maxZ, 0, wide ? Math.PI / 2 : 0, app.layout === 'land' ? 0.6 : 0.42, 1.02);
  }
  return centred(app, h);
}

/**
 * The camera view that fits a ground box into the free part of the screen. `yawTo` turns the camera (shortest way),
 * `pitchTo` sets the tilt, `fit` is the margin around the box.
 */
function viewForBox(app: App, minX: number, minZ: number, maxX: number, maxZ: number, minR: number, yawTo?: number, pitchTo?: number, fit = 1.15): View {
  // the panel may have opened a moment ago: measure the map as it is now
  app.stage.resize();
  const rig = app.stage.rig;
  const el = app.stage.renderer.domElement;
  const W = el.clientWidth || 1, H = el.clientHeight || 1;
  const narrow = app.compact;
  const f = freeRect(app, W, H);
  const tanHalf = Math.tan((app.stage.camera.fov * Math.PI) / 360);
  const wX = maxX - minX, wZ = maxZ - minZ;
  const fw = f.x1 - f.x0, fh = f.y1 - f.y0;
  // on a portrait screen turn a wide site so its long side runs up the screen
  let yaw = yawTo !== undefined ? rig.cur.yaw + Math.atan2(Math.sin(yawTo - rig.cur.yaw), Math.cos(yawTo - rig.cur.yaw)) : rig.goal.yaw;
  if (yawTo === undefined && narrow && fw / fh < 1 && wX > wZ * 1.4 && wX > 60) yaw = nearestYaw(yaw, Math.PI / 2);
  const cy = Math.abs(Math.cos(yaw)), sy = Math.abs(Math.sin(yaw));
  const hor = cy * wX + sy * wZ, ver = sy * wX + cy * wZ;
  const pitch = pitchTo ?? (rig.cur.pitch < 0.35 ? rig.cur.pitch : Math.min(Math.max(rig.cur.pitch, 0.6), 1.1));
  const fitW = (hor * fit) / (2 * tanHalf * (fw / H));
  const fitH = (ver * fit * Math.max(0.55, Math.cos(pitch))) / (2 * tanHalf * (fh / H));
  const r = Math.min(Math.max(rig.maxR, rig.home().r * 1.05), Math.max(minR * (narrow ? 1.6 : 1), fitW, fitH));
  let tx = (minX + maxX) / 2, tz = (minZ + maxZ) / 2;
  const fx = -Math.sin(yaw), fz = -Math.cos(yaw), rx = Math.cos(yaw), rz = -Math.sin(yaw);
  const vh = 2 * r * tanHalf, vw = vh * (W / H);
  // move the target so the box lands in the middle of the free rectangle
  const dx = (W / 2 - (f.x0 + f.x1) / 2) / W * vw;
  const dy = (H / 2 - (f.y0 + f.y1) / 2) / H * (vh / Math.max(0.4, Math.cos(pitch)));
  tx += rx * dx - fx * dy;
  tz += rz * dx - fz * dy;
  const rMax = Math.max(rig.maxR, rig.home().r * 1.05);
  return refineFit(app.stage.camera, { tx, tz, r, pitch, yaw }, [minX, minZ, maxX, maxZ], f, W, H, fit, Math.max(minR * (narrow ? 1.6 : 1), 7), rMax);
}

const scratch = new THREE.PerspectiveCamera();
const ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

function place(cam: THREE.PerspectiveCamera, v: View): void {
  cam.position.set(v.tx + v.r * Math.sin(v.pitch) * Math.sin(v.yaw), v.r * Math.cos(v.pitch), v.tz + v.r * Math.sin(v.pitch) * Math.cos(v.yaw));
  cam.rotation.order = 'YXZ';
  cam.rotation.set(-(Math.PI / 2 - v.pitch), v.yaw, 0);
  cam.near = Math.max(0.5, v.r / 200);
  cam.updateProjectionMatrix();
  cam.updateMatrixWorld();
}

/**
 * The estimate above ignores perspective (the near edge of a tilted box looks bigger than the far one): project the
 * box with a scratch camera and correct distance and target a few times, so the whole box lands in the free part.
 */
function refineFit(cam: THREE.PerspectiveCamera, v: View, box: [number, number, number, number], f: Box, W: number, H: number, fit: number, rMin: number, rMax: number): View {
  scratch.fov = cam.fov; scratch.aspect = W / H; scratch.far = cam.far;
  const [x0, z0, x1, z1] = box, corners = [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
  const p = new THREE.Vector3(), ray = new THREE.Raycaster(), hit = new THREE.Vector3(), hit2 = new THREE.Vector3();
  const toGround = (sx: number, sy: number, out: THREE.Vector3) => {
    ray.setFromCamera(new THREE.Vector2((sx / W) * 2 - 1, -(sy / H) * 2 + 1), scratch);
    return ray.ray.intersectPlane(ground, out);
  };
  const out = { ...v };
  for (let k = 0; k < 6; k++) {
    place(scratch, out);
    let a0 = Infinity, b0 = Infinity, a1 = -Infinity, b1 = -Infinity, behind = false;
    for (const [x, z] of corners) {
      p.set(x, 0, z).project(scratch);
      if (p.z > 1) behind = true;
      const sx = (p.x + 1) / 2 * W, sy = (1 - p.y) / 2 * H;
      a0 = Math.min(a0, sx); a1 = Math.max(a1, sx); b0 = Math.min(b0, sy); b1 = Math.max(b1, sy);
    }
    if (behind) { out.r = Math.min(rMax, out.r * 1.3); continue; }
    const fw = f.x1 - f.x0, fh = f.y1 - f.y0;
    const need = Math.max(((a1 - a0) * fit) / fw, ((b1 - b0) * fit) / fh);
    // move the target so the projected box's middle sits in the middle of the free part
    const c = toGround((a0 + a1) / 2, (b0 + b1) / 2, hit), m = toGround((f.x0 + f.x1) / 2, (f.y0 + f.y1) / 2, hit2);
    if (c && m) { out.tx += c.x - m.x; out.tz += c.z - m.z; }
    const r = Math.min(rMax, Math.max(rMin, out.r * need));
    if (Math.abs(r - out.r) < out.r * 0.02 && (!c || !m || Math.hypot(c.x - m.x, c.z - m.z) < out.r * 0.01)) break;
    out.r = r;
  }
  return out;
}

export function flyToBox(app: App, minX: number, minZ: number, maxX: number, maxZ: number, minR = 60, yawTo?: number): void {
  app.stage.rig.flyTo(viewForBox(app, minX, minZ, maxX, maxZ, minR, yawTo), app.reduced);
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
    case 'br': { const b = idx.bridges.get(sel.id); return b ? b.points.map(([x, z]) => ({ x, z })) : []; }
    case 'rs': { const r = app.world!.resources.find((x) => x.id === sel.id); return r ? [{ x: r.x - 10, z: r.z - 10 }, { x: r.x + r.w + 10, z: r.z + r.d + 10 }] : []; }
    case 'ep': { const e = idx.endpoints.get(sel.id); return e ? [{ x: e.gate.x - 8, z: e.gate.z - 8 }, { x: e.gate.x + 8, z: e.gate.z + 8 }] : []; }
    case 'r': { const r = idx.route(sel.id); return r ? r.points.map(([x, z]) => ({ x, z })) : []; }
    case 'a': { const a = idx.area(sel.id); return a ? [{ x: a.rect.x, z: a.rect.z }, { x: a.rect.x + a.rect.w, z: a.rect.z + a.rect.d }] : []; }
    case 'st': return bpts((sel.ids ?? [sel.id]).flatMap((id) => { const r = idx.roads.get(id); return r ? [r.from, r.to] : []; }));
    case 'sh': {
      const s = idx.shapes.get(sel.id);
      if (!s) return [];
      // Ruch: the lineage includes the resources the shape is kept in
      const res = app.shown === 'ruch' ? lineageOf(app.world!.traffic, sel.id).resources.map((id) => app.world!.resources.find((r) => r.id === id)).filter((r) => !!r) : [];
      const pts = [...bpts([...s.users, ...s.writers, ...s.readers]), ...res.flatMap((r) => [{ x: r!.x, z: r!.z }, { x: r!.x + r!.w, z: r!.z + r!.d }])];
      // a shape nobody uses yet: the file that declares it
      return pts.length ? pts : bpts([app.world!.buildings.find((b) => b.path === s.file)?.id]);
    }
    case 'sm': {
      const s = app.world!.smells.find((x) => x.id === sel.id);
      if (!s) return [];
      if (!s.buildingIds.length) return s.areaIds.flatMap((id) => anchorsOf(app, { t: 'a', id }));
      return bpts(s.buildingIds.slice(0, 1));
    }
    case 'fl': { const f = app.world!.flows.find((x) => x.id === sel.id); return f ? f.points.map(([x, z]) => ({ x, z })) : []; }
    case 'tr': { const t = app.world!.traffic.find((x) => x.id === sel.id); return t ? t.points.map(([x, z]) => ({ x, z })) : []; }
    case 'pd': { const d = app.turnCtl.turn?.plan?.dependencies[Number(sel.id)]; return d ? d.points.map(([x, z]) => ({ x, z })) : []; }
    case 'ch': {
      const w = app.changeCtl.where(sel.id);
      if (w?.building) return bpts([w.building.id]);
      return w?.site ? [{ x: w.site.x - 6, z: w.site.z - 6 }, { x: w.site.x + w.site.w + 6, z: w.site.z + w.site.d + 6 }] : [];
    }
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

/** Camera yaw that looks at a gate from its bridge side (the gate's angle points from the toll house to the bridge). */
export function gateYaw(angle: number): number { return Math.atan2(Math.cos(angle), Math.sin(angle)); }

export function flyToSel(app: App, sel: Sel): void {
  const box = boxOf(anchorsOf(app, sel));
  if (!box) return;
  // look at a gate (or a bridge's first gate) from its bridge
  const gate = sel.t === 'g' ? app.idx!.gates.get(sel.id) : sel.t === 'ep' ? app.idx!.endpoints.get(sel.id)?.gate
    : sel.t === 'br' ? app.idx!.gates.get(app.idx!.bridges.get(sel.id)?.gateIds[0] ?? '') : undefined;
  const yaw = gate ? gateYaw(gate.angle) : undefined;
    // buildings are at most a few metres tall now: a building fly-to only needs a close view that still shows its
  // neighbours; a tall landmark asks for a bit more distance
  const b = sel.t === 'b' ? app.idx!.building(sel.id) : sel.t === 'ch' ? app.changeCtl.where(sel.id)?.building ?? null : null;
  const near = b ? Math.max(42, modelTop(b) * 4.5) : 52;
  const tangle = sel.t === 'sm' && !app.world!.smells.find((x) => x.id === sel.id)?.buildingIds.length;
  flyToBox(app, ...box, (sel.t === 'b' || sel.t === 'ch' || sel.t === 'ev' || sel.t === 'sm') && !tangle ? near : sel.t === 'a' || tangle ? 40 : sel.t === 'dec' || sel.t === 'site' ? 80 : 85, yaw);
}

export const PRESETS = {
  land(app: App) { app.stage.rig.flyTo(homeView(app), app.reduced); },
  plan(app: App) {
    const h = homeOf(app);
    app.stage.rig.flyTo(centred(app, { ...h, tz: h.tz - h.r * 0.04, pitch: 0, yaw: 0, r: h.r * 1.05 }), app.reduced);
  },
  iso(app: App) {
    const h = homeOf(app);
    app.stage.rig.flyTo(centred(app, { ...h, yaw: Math.PI / 4, pitch: 0.96, r: h.r * 0.95 }), app.reduced);
  },
  street(app: App) {
    const rig = app.stage.rig;
    const a = app.sel ? boxOf(anchorsOf(app, app.sel)) : null;
    const tx = a ? (a[0] + a[2]) / 2 : rig.cur.tx, tz = a ? (a[1] + a[3]) / 2 : rig.cur.tz;
    // stand a few lots away from the selected building, eyes at about a third of its height (2.2 m at least)
    const b = app.sel?.t === 'b' ? app.idx?.building(app.sel.id) : null;
    const r = b ? Math.min(40, Math.max(20, modelScale(b) * 6)) : 34;
    const eye = b ? Math.max(2.2, modelTop(b) * 0.35) : 2.6;
    rig.flyTo(centred(app, { tx, tz, r, yaw: rig.goal.yaw, pitch: Math.min(PITCH_MAX - 0.05, Math.acos(Math.min(1, eye / r))) }), app.reduced);
  },
  north(app: App) { app.stage.rig.flyTo({ yaw: 0 }, app.reduced); },
};
