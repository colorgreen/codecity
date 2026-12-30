// Touch camera = the "Mieszkanie 3D" viewer. Oracle: the real three OrbitControls configured as there (damping on,
// touches ONE = PAN / TWO = DOLLY_ROTATE, screenSpacePanning off) plus the reference twist listener, driven by the same
// synthetic touch pointer events as CameraInput on the CameraRig; the converged poses must agree.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { describe, expect, it } from 'vitest';
import { CameraInput, type InputHooks } from '../src/camera/input';
import { CameraRig, type View } from '../src/camera/rig';
import { pairOf, pinchFactor, touchOrbit, touchPan, twistDelta } from '../src/camera/touch';

const W = 400, H = 800, FOV = 45;
type Fn = (e: unknown) => void;

/** Minimal element: listeners, pointer capture, size. Events are dispatched by hand. */
class FakeEl {
  ls = new Map<string, Fn[]>();
  doc = { ls: new Map<string, Fn[]>(), addEventListener(t: string, f: Fn) { this.ls.set(t, [...(this.ls.get(t) ?? []), f]); }, removeEventListener(t: string, f: Fn) { this.ls.set(t, (this.ls.get(t) ?? []).filter((g) => g !== f)); } };
  get ownerDocument() { return this.doc; }
  style: Record<string, string> = {};
  clientWidth = W; clientHeight = H;
  cap = new Set<number>();
  addEventListener(t: string, f: Fn) { this.ls.set(t, [...(this.ls.get(t) ?? []), f]); }
  removeEventListener(t: string, f: Fn) { this.ls.set(t, (this.ls.get(t) ?? []).filter((g) => g !== f)); }
  setPointerCapture(id: number) { this.cap.add(id); }
  hasPointerCapture(id: number) { return this.cap.has(id); }
  releasePointerCapture(id: number) { this.cap.delete(id); }
  getBoundingClientRect() { return { left: 0, top: 0, width: W, height: H, right: W, bottom: H, x: 0, y: 0 }; }
  emit(type: string, e: object) {
    for (const f of this.ls.get(type) ?? []) f(e);
    if (type !== 'pointerdown') for (const f of this.doc.ls.get(type) ?? []) f(e); // OrbitControls listens on the document
  }
}

const ev = (type: string, id: number, x: number, y: number) => ({
  type, pointerId: id, pointerType: 'touch', clientX: x, clientY: y, pageX: x, pageY: y, offsetX: x, offsetY: y,
  button: 0, buttons: type === 'pointerup' ? 0 : 1, shiftKey: false, ctrlKey: false, metaKey: false, preventDefault() {},
});

/** Reference viewer: OrbitControls as configured there, plus its two-finger twist on touch events. */
function reference(v: View) {
  const el = new FakeEl();
  const cam = new THREE.PerspectiveCamera(FOV, W / H, 0.5, 5000);
  cam.position.set(v.tx + v.r * Math.sin(v.pitch) * Math.sin(v.yaw), v.r * Math.cos(v.pitch), v.tz + v.r * Math.sin(v.pitch) * Math.cos(v.yaw));
  const c = new OrbitControls(cam, el as unknown as HTMLElement);
  c.target.set(v.tx, 0, v.tz);
  c.enableDamping = true;
  c.touches = { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_ROTATE };
  c.screenSpacePanning = false;
  // the renderer refreshes the camera matrix every frame; OrbitControls pans along its columns
  const render = () => cam.updateMatrixWorld();
  c.update(); render();
  const pts = new Map<number, { x: number; y: number }>();
  let twist: number | null = null;
  const angle = () => { const [a, b] = [...pts.values()]; return Math.atan2(b.y - a.y, b.x - a.x); };
  const touchList = () => { twist = pts.size === 2 ? angle() : null; };
  return {
    down(id: number, x: number, y: number) { el.emit('pointerdown', ev('pointerdown', id, x, y)); pts.set(id, { x, y }); touchList(); },
    move(id: number, x: number, y: number) {
      el.emit('pointermove', ev('pointermove', id, x, y)); pts.set(id, { x, y }); render();
      if (pts.size !== 2 || twist === null) return;
      const a = angle(), d = Math.atan2(Math.sin(a - twist), Math.cos(a - twist));
      twist = a;
      const off = cam.position.clone().sub(c.target).applyAxisAngle(THREE.Object3D.DEFAULT_UP, d);
      cam.position.copy(c.target).add(off); c.update(); render();
    },
    up(id: number) { const p = pts.get(id)!; el.emit('pointerup', ev('pointerup', id, p.x, p.y)); pts.delete(id); touchList(); },
    frames(n: number) { for (let i = 0; i < n; i++) { c.update(); render(); } },
    view(): View {
      const o = cam.position.clone().sub(c.target), s = new THREE.Spherical().setFromVector3(o);
      return { tx: c.target.x, tz: c.target.z, r: s.radius, yaw: s.theta, pitch: s.phi };
    },
  };
}

/**
 * Code City: CameraInput on a CameraRig with the same events, routed like the DOM: the canvas and an overlay node sit
 * in the map container (`.scene`), `outside` is other UI. A touch stays on its down target (implicit capture) unless
 * captured to the canvas; events bubble to the container (when inside it) and to the window.
 */
function ours(v: View, hooks: Partial<InputHooks> = {}) {
  const el = new FakeEl(), map = new FakeEl(), win = new FakeEl();
  const overlay = { name: 'overlay' }, outside = { name: 'outside' };
  Object.assign(map, { contains: (n: unknown) => n === map || n === el || n === overlay });
  Object.assign(el, { parentElement: map });
  (globalThis as unknown as { window: unknown }).window = win;
  const cam = new THREE.PerspectiveCamera(FOV, W / H, 0.5, 5000);
  const rig = new CameraRig(cam, { minX: -5000, minZ: -5000, maxX: 5000, maxZ: 5000 });
  rig.cur = { ...v }; rig.goal = { ...v }; rig.apply();
  const input = new CameraInput(el as unknown as HTMLElement, rig, { click() {}, dblclick() {}, home() {}, manual() {}, wake() {}, ...hooks });
  const pts = new Map<number, { x: number; y: number }>(), targets = new Map<number, unknown>();
  const send = (type: string, id: number, x: number, y: number) => {
    const target = el.cap.has(id) ? el : targets.get(id), e = { ...ev(type, id, x, y), target };
    const call = (o: FakeEl) => { for (const f of o.ls.get(type) ?? []) f(e); };
    if (target === el) call(el);
    if ((map as unknown as { contains(n: unknown): boolean }).contains(target)) call(map);
    call(win);
  };
  return {
    rig, input, el, overlay, outside,
    down(id: number, x: number, y: number, target: unknown = el) { targets.set(id, target); send('pointerdown', id, x, y); pts.set(id, { x, y }); },
    move(id: number, x: number, y: number) { send('pointermove', id, x, y); pts.set(id, { x, y }); rig.update(1 / 60); },
    up(id: number) { const p = pts.get(id)!; send('pointerup', id, p.x, p.y); pts.delete(id); targets.delete(id); },
    frames(n: number) { for (let i = 0; i < n; i++) rig.update(1 / 60); },
    view: () => ({ ...rig.cur }),
  };
}

type Sys = ReturnType<typeof reference> | ReturnType<typeof ours>;
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
function same(a: View, b: View, eps = 1e-3) {
  expect(a.tx).toBeCloseTo(b.tx, 1); expect(a.tz).toBeCloseTo(b.tz, 1);
  expect(Math.abs(a.tx - b.tx) / Math.max(1, Math.abs(b.r))).toBeLessThan(eps);
  expect(Math.abs(a.tz - b.tz) / Math.max(1, Math.abs(b.r))).toBeLessThan(eps);
  expect(Math.abs(a.r - b.r) / b.r).toBeLessThan(eps);
  expect(Math.abs(wrap(a.yaw - b.yaw))).toBeLessThan(eps);
  expect(Math.abs(a.pitch - b.pitch)).toBeLessThan(eps);
}
/** Drag pointer `id` from (x0,y0) to (x1,y1) in n steps. */
function drag(s: Sys, id: number, x0: number, y0: number, x1: number, y1: number, n = 20) {
  for (let i = 1; i <= n; i++) s.move(id, x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n);
}
/** Both fingers at once, positions as a function of t in [0,1]. */
function gesture(s: Sys, f: (t: number) => [number, number, number, number], n = 30) {
  for (let i = 1; i <= n; i++) { const [ax, ay, bx, by] = f(i / n); s.move(1, ax, ay); s.move(2, bx, by); }
}
const start: View = { tx: 30, tz: -40, r: 160, yaw: 0.9, pitch: 0.75 };

describe('touch camera = Mieszkanie 3D viewer (oracle: real OrbitControls)', () => {
  it('one finger pans over the ground in both axes at a tilted, turned view, never rotates', () => {
    for (const [dx, dy] of [[120, 0], [0, 150], [-80, 60]]) {
      const ref = reference(start), me = ours(start);
      for (const s of [ref, me] as Sys[]) { s.down(1, 200, 400); drag(s, 1, 200, 400, 200 + dx, 400 + dy); s.up(1); s.frames(600); }
      same(me.view(), ref.view());
      expect(me.view().yaw).toBeCloseTo(start.yaw, 6);
      expect(me.view().pitch).toBeCloseTo(start.pitch, 6);
      expect(Math.hypot(me.view().tx - start.tx, me.view().tz - start.tz)).toBeGreaterThan(5);
    }
  });

  it('two fingers moved together orbit and tilt', () => {
    const ref = reference(start), me = ours(start);
    for (const s of [ref, me] as Sys[]) {
      s.down(1, 150, 400); s.down(2, 250, 400);
      gesture(s, (t) => [150 + 60 * t, 400 - 40 * t, 250 + 60 * t, 400 - 40 * t]);
      s.up(1); s.up(2); s.frames(600);
    }
    same(me.view(), ref.view());
    expect(me.view().tx).toBeCloseTo(start.tx, 6);
    expect(Math.abs(me.view().yaw - start.yaw)).toBeGreaterThan(0.2);
  });

  it('pinch zooms towards the target', () => {
    for (const k of [1.6, 0.7]) {
      const ref = reference(start), me = ours(start);
      for (const s of [ref, me] as Sys[]) {
        s.down(1, 150, 400); s.down(2, 250, 400);
        gesture(s, (t) => [200 - 50 * (1 + (k - 1) * t), 400, 200 + 50 * (1 + (k - 1) * t), 400]);
        s.up(1); s.up(2); s.frames(600);
      }
      same(me.view(), ref.view());
      expect(me.view().r).toBeCloseTo(start.r / k, 3);
      expect(me.view().tx).toBeCloseTo(start.tx, 6);
    }
  });

  it('twist turns around the vertical axis through the target, with the reference sign', () => {
    const ref = reference(start), me = ours(start);
    for (const s of [ref, me] as Sys[]) {
      s.down(1, 150, 400); s.down(2, 250, 400);
      // fingers turn clockwise on screen by 0.6 rad around a fixed centre at a fixed distance
      gesture(s, (t) => { const a = 0.6 * t; return [200 - 50 * Math.cos(a), 400 - 50 * Math.sin(a), 200 + 50 * Math.cos(a), 400 + 50 * Math.sin(a)]; });
      s.up(1); s.up(2); s.frames(600);
    }
    same(me.view(), ref.view());
    expect(wrap(me.view().yaw - start.yaw)).toBeCloseTo(0.6, 3);
    expect(me.view().r).toBeCloseTo(start.r, 3);
  });

  it('pinch, twist and drag together; then one finger lifts and the other pans on without a jump', () => {
    const ref = reference(start), me = ours(start);
    for (const s of [ref, me] as Sys[]) {
      s.down(1, 140, 420); s.down(2, 260, 380);
      gesture(s, (t) => { const a = -0.4 * t, d = 60 * (1 + 0.5 * t); return [200 + 30 * t - d * Math.cos(a), 400 + 50 * t - d * Math.sin(a), 200 + 30 * t + d * Math.cos(a), 400 + 50 * t + d * Math.sin(a)]; });
      s.frames(600);
      s.up(2);
      s.frames(5);
    }
    same(me.view(), ref.view());
    const mid = me.view();
    // the remaining finger is where it was: lifting caused no movement of its own
    me.frames(600); ref.frames(600);
    same(me.view(), mid, 1e-2);
    for (const s of [ref, me] as Sys[]) { drag(s, 1, 200 + 30 - 90 * Math.cos(-0.4), 450 - 90 * Math.sin(-0.4), 100, 300); s.up(1); s.frames(600); }
    same(me.view(), ref.view());
  });

  it('a second finger during a pan switches to the two-finger gesture without a jump', () => {
    const ref = reference(start), me = ours(start);
    for (const s of [ref, me] as Sys[]) {
      s.down(1, 200, 400); drag(s, 1, 200, 400, 260, 450); s.frames(600);
      s.down(2, 300, 300); s.frames(600);
      gesture(s, (t) => [260 - 20 * t, 450 + 30 * t, 300 - 20 * t, 300 + 30 * t]);
      s.up(1); s.up(2); s.frames(600);
    }
    same(me.view(), ref.view());
  });

  it('does not glide: the camera is where the reference ends up as soon as the fingers move, and rests when they lift', () => {
    const ref = reference(start), me = ours(start);
    for (const s of [ref, me] as Sys[]) { s.down(1, 200, 400); s.move(1, 200, 440); }
    ref.frames(600);                       // the reference needs its damping to run out; ours is already there
    expect(me.rig.moving).toBe(false);
    same(me.view(), ref.view());
    me.up(1); ref.up(1);
    expect(me.rig.moving).toBe(false);
    expect(me.input.active).toBe(false);
    // two fingers: orbit, pinch and twist are immediate too
    for (const s of [ref, me] as Sys[]) { s.down(1, 200, 400); s.down(2, 300, 400); s.move(1, 210, 430); s.move(2, 330, 410); }
    ref.frames(600);
    expect(me.rig.moving).toBe(false);
    same(me.view(), ref.view());
  });
});

describe('mouse camera', () => {
  it('does not glide: the view rests where the button is released, for rotation and for panning', () => {
    for (const button of [0, 2]) {
      const me = ours(start);
      const send = (type: string, x: number, y: number) => {
        for (const f of me.el.ls.get(type) ?? []) f({ ...ev(type, 1, x, y), pointerType: 'mouse', button });
      };
      send('pointerdown', 200, 400);
      for (let i = 1; i <= 5; i++) { send('pointermove', 200 + 12 * i, 400 + 6 * i); me.frames(1); }
      const held = me.view();
      expect(held).not.toEqual(start);
      send('pointerup', 260, 430);
      expect(me.rig.moving).toBe(false);
      expect(me.input.active).toBe(false);
      me.frames(60);
      expect(me.view()).toEqual(held);
    }
  });
});

describe('touch taps and hooks', () => {
  it('a tap clicks; a drag or a two-finger gesture never does; manipulation calls manual()', () => {
    const log: string[] = [];
    const me = ours(start, { click: (x, y) => log.push(`click ${x},${y}`), manual: () => log.push('manual') });
    me.down(1, 100, 100); me.move(1, 102, 101); me.up(1);
    expect(log).toEqual(['click 102,101']);
    log.length = 0;
    me.down(1, 100, 100); me.move(1, 130, 100); me.up(1);
    expect(log).toContain('manual'); expect(log.some((l) => l.startsWith('click'))).toBe(false);
    log.length = 0;
    me.down(1, 100, 100); me.down(2, 200, 100); me.up(2); me.up(1);
    expect(log).toEqual([]);
  });

  it('touches on a map overlay join the gesture like touches on the canvas', () => {
    // one finger dragging from an overlay pans exactly like from the canvas
    const a = ours(start), b = ours(start);
    a.down(1, 200, 400); drag(a, 1, 200, 400, 260, 470); a.up(1); a.frames(600);
    b.down(1, 200, 400, b.overlay); drag(b, 1, 200, 400, 260, 470); b.up(1); b.frames(600);
    same(b.view(), a.view(), 1e-9);
    expect(Math.hypot(b.view().tx - start.tx, b.view().tz - start.tz)).toBeGreaterThan(5);
    // one finger on the canvas and one on an overlay: a two-finger pinch, the same as both on the canvas
    const c = ours(start), d = ours(start);
    c.down(1, 150, 400); c.down(2, 250, 400);
    d.down(1, 150, 400); d.down(2, 250, 400, d.overlay);
    for (const s of [c, d]) { gesture(s, (t) => [150 - 40 * t, 400, 250 + 40 * t, 400]); s.up(1); s.up(2); s.frames(600); }
    same(d.view(), c.view(), 1e-9);
    expect(d.view().r).toBeLessThan(start.r * 0.8);
  });

  it('a tap on an overlay is its own click: no canvas pick, no capture; a drag from it is captured to the canvas', () => {
    const log: string[] = [];
    const me = ours(start, { click: () => log.push('click'), manual: () => log.push('manual') });
    me.down(1, 100, 100, me.overlay);
    expect(me.el.cap.has(1)).toBe(false);
    me.up(1);
    expect(log).toEqual([]);
    // past the tap slop the touch moves to the canvas, so the overlay gets no click on the lift
    me.down(1, 100, 100, me.overlay); me.move(1, 103, 100);
    expect(me.el.cap.has(1)).toBe(false);
    me.move(1, 130, 100);
    expect(me.el.cap.has(1)).toBe(true);
    me.up(1);
    expect(log).toContain('manual'); expect(log).not.toContain('click');
    // a second finger makes it a gesture at once: the overlay finger is captured too
    me.down(1, 100, 100, me.overlay); me.down(2, 200, 100);
    expect(me.el.cap.has(1)).toBe(true);
    me.up(1); me.up(2);
  });

  it('touches on UI outside the map never move the camera; a lift elsewhere still ends a touch', () => {
    const me = ours(start);
    me.down(1, 200, 400, me.outside); drag(me, 1, 200, 400, 300, 500); me.up(1); me.frames(600);
    same(me.view(), start, 1e-9);
    expect(me.input.active).toBe(false);
    me.down(1, 200, 400, me.overlay);
    expect(me.input.active).toBe(true);
    // the lift lands outside the map (the overlay node was re-laid out): the window listener ends it
    const w = (globalThis as unknown as { window: FakeEl }).window;
    for (const f of w.ls.get('pointerup') ?? []) f({ ...ev('pointerup', 1, 200, 400), target: me.outside });
    expect(me.input.active).toBe(false);
  });

  it('flip preferences do not change touch directions', () => {
    const plain = ours(start), flipped = ours(start);
    flipped.input.flips = { rotH: true, rotV: true, panH: true, panV: true };
    flipped.input.invert = { h: true, v: true }; flipped.input.panInvert = { h: false, v: false };
    for (const s of [plain, flipped]) { s.down(1, 200, 400); drag(s, 1, 200, 400, 260, 470); s.up(1); s.frames(600); }
    same(flipped.view(), plain.view(), 1e-9);
  });
});

describe('touch maths', () => {
  it('formulas from OrbitControls', () => {
    // top-down at yaw 0: drag right moves the target left (-x), drag down moves it north (-z)
    const k = 2 * 100 * Math.tan(FOV / 2 * Math.PI / 180) / H;
    const p = touchPan(10, 0, { r: 100, yaw: 0 }, FOV, H), q = touchPan(0, 10, { r: 100, yaw: 0 }, FOV, H);
    expect(p.tx).toBeCloseTo(-10 * k); expect(p.tz).toBeCloseTo(0);
    expect(q.tx).toBeCloseTo(0); expect(q.tz).toBeCloseTo(-10 * k);
    expect(touchOrbit(H, 0, H).yaw).toBeCloseTo(-2 * Math.PI);
    expect(touchOrbit(0, 100, H).pitch).toBeCloseTo(-2 * Math.PI * 100 / H);
    expect(pinchFactor(100, 200)).toBe(0.5); expect(pinchFactor(0, 10)).toBe(1);
    expect(twistDelta(Math.PI - 0.1, -Math.PI + 0.1)).toBeCloseTo(0.2);
    expect(pairOf({ x: 0, y: 0 }, { x: 10, y: 10 })).toEqual({ d: Math.hypot(10, 10), a: Math.PI / 4, mx: 5, my: 5 });
  });
});
