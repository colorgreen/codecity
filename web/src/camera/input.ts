// Mouse, touch and keyboard input for the camera rig.
import * as THREE from 'three';
import type { CameraRig } from './rig';
import { GLIDE_RATE, pairOf, pinchFactor, touchOrbit, touchPan, twistDelta, type Pair } from './touch';
import { browserStore, dragRotation, effectivePan, effectiveRotate, keyRotation, panStep, readFlips, resetFlips, writeFlip, type CameraFlips, type FlipAxis, type PanInvert, type RotateInvert } from './prefs';

export interface InputHooks {
  click(x: number, y: number): void;
  dblclick(x: number, y: number): void;
  home(): void;
  escape(): void;
  /** called on any user camera manipulation (e.g. to stop follow mode) */
  manual(): void;
  wake(): void;
  /** pointer moving over the scene with no button pressed (hover) */
  hover?(x: number, y: number): void;
}


export class CameraInput {
  private pointers = new Map<number, { x: number; y: number }>();
  private mode: 'none' | 'rotate' | 'pan' = 'none';
  /** touch pointers, separate from the mouse/pen path; 1 = pan the map, 2 = pinch/orbit/twist (camera/touch.ts) */
  private touches = new Map<number, { x: number; y: number }>();
  private tmode: 'none' | 'pan' | 'pair' | 'idle' = 'none';
  private tlast = { x: 0, y: 0 };
  /** touches that started on a map overlay (label, marker, sign): captured to the canvas only once they are no tap */
  private onOverlay = new Set<number>();
  private pair: Pair = { d: 0, a: 0, mx: 0, my: 0 };
  private grab: THREE.Vector3 | null = null;
  private down = { x: 0, y: 0, t: 0, moved: false, canvas: true };
  private keys = new Set<string>();
  private vel = { yaw: 0, pitch: 0 };
  /** per-axis flips relative to the defaults; persisted in localStorage (camera/prefs.ts) */
  flips: CameraFlips = readFlips(browserStore());
  /** effective rotation and pan directions, always derived from `flips` */
  invert: RotateInvert = effectiveRotate(this.flips);
  panInvert: PanInvert = effectivePan(this.flips);

  /** Flip one axis; applies at once to the live controller (and stops any inertia of the old direction). */
  setFlip(axis: FlipAxis, v: boolean): void {
    this.flips = { ...this.flips, [axis]: v };
    writeFlip(browserStore(), axis, v);
    this.applyFlips();
  }

  resetFlips(): void {
    this.flips = resetFlips(browserStore());
    this.applyFlips();
  }

  private applyFlips(): void {
    this.invert = effectiveRotate(this.flips);
    this.panInvert = effectivePan(this.flips);
    this.vel = { yaw: 0, pitch: 0 };
    this.rig.goal = { ...this.rig.cur };
  }

  /** While false (e.g. in the prefab view) the map camera ignores pointer and keyboard input. */
  enabled = true;

  /**
   * `map` holds the canvas and the overlay layers drawn over the map (labels, bubbles, signs, markers; default: the
   * canvas's parent, `.scene`). Touches starting anywhere inside it drive the camera; the rest of the UI never does.
   */
  constructor(private el: HTMLElement, private rig: CameraRig, private hooks: InputHooks, map: HTMLElement = el.parentElement ?? el) {
    map.addEventListener('pointerdown', this.onTouchDown);
    map.addEventListener('pointermove', this.onTouchMove);
    map.addEventListener('pointerup', this.onTouchUp);
    map.addEventListener('pointercancel', this.onTouchUp);
    // an overlay node may be re-laid out under the finger: still end the touch if the lift lands elsewhere
    window.addEventListener('pointerup', this.onTouchUp);
    window.addEventListener('pointercancel', this.onTouchUp);
    el.addEventListener('pointerdown', this.onDown);
    el.addEventListener('pointermove', this.onMove);
    el.addEventListener('pointerup', this.onUp);
    el.addEventListener('pointercancel', this.onUp);
    el.addEventListener('wheel', this.onWheel, { passive: false });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('dblclick', (e) => this.hooks.dblclick(e.offsetX, e.offsetY));
    window.addEventListener('keydown', this.onKey);
    window.addEventListener('keyup', (e) => this.keys.delete(e.key.toLowerCase()));
    window.addEventListener('blur', () => this.keys.clear());
  }

  private ndc(x: number, y: number): [number, number] {
    const r = this.el.getBoundingClientRect();
    return [(x / r.width) * 2 - 1, -(y / r.height) * 2 + 1];
  }
  private ground(x: number, y: number) { const [nx, ny] = this.ndc(x, y); return this.rig.groundAt(nx, ny); }
  private local(e: PointerEvent) { const r = this.el.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }

  private onDown = (e: PointerEvent) => {
    if (!this.enabled || e.pointerType === 'touch') return; // touch: onTouchDown on the map container
    this.el.setPointerCapture(e.pointerId);
    const p = this.local(e);
    this.pointers.set(e.pointerId, p);
    this.down = { x: p.x, y: p.y, t: performance.now(), moved: false, canvas: true };
    this.vel = { yaw: 0, pitch: 0 };
    this.mode = e.button === 2 || e.button === 1 || e.shiftKey ? 'pan' : 'rotate';
    if (this.mode === 'pan') this.grab = this.ground(p.x, p.y);
    this.hooks.wake();
  };

  // Touch, like OrbitControls in the flat viewer: deltas glide (goal only, GLIDE_RATE), pinch and twist are immediate.
  // A glide in progress keeps going when a finger comes down, as there.
  private onTouchDown = (e: PointerEvent) => {
    if (!this.enabled || e.pointerType !== 'touch' || this.touches.has(e.pointerId)) return;
    const t = e.target as Node | null; // always inside the map container: the listener sits on it
    const id = e.pointerId, p = this.local(e);
    // a touch on the canvas is captured at once; one on an overlay keeps its target so a tap still clicks the overlay
    if (t === this.el) this.el.setPointerCapture(id); else this.onOverlay.add(id);
    this.touches.set(id, p);
    if (this.touches.size === 1) this.down = { x: p.x, y: p.y, t: performance.now(), moved: false, canvas: t === this.el };
    else this.down.moved = true; // a multi-finger gesture is never a tap
    if (this.down.moved) this.captureOverlayTouches();
    this.touchRestart();
    this.hooks.wake();
  };

  /** Once a touch is no tap, move its overlay touches to the canvas: the overlay then gets no click on the lift. */
  private captureOverlayTouches() {
    for (const id of this.onOverlay) { try { this.el.setPointerCapture(id); } catch { /* pointer already gone */ } }
    this.onOverlay.clear();
  }

  /** Re-anchor on every change of the finger count, from where the fingers are now (no jump). */
  private touchRestart() {
    const pts = [...this.touches.values()];
    if (pts.length === 1) { this.tmode = 'pan'; this.tlast = { ...pts[0] }; }
    else if (pts.length === 2) { this.tmode = 'pair'; this.pair = pairOf(pts[0], pts[1]); }
    else this.tmode = pts.length ? 'idle' : 'none';
  }

  private onTouchMove = (e: PointerEvent) => {
    if (e.pointerType !== 'touch' || !this.touches.has(e.pointerId)) return;
    const p = this.local(e);
    this.touches.set(e.pointerId, p);
    const h = this.el.clientHeight || this.el.getBoundingClientRect().height;
    if (this.tmode === 'pan') {
      if (!this.down.moved && Math.hypot(p.x - this.down.x, p.y - this.down.y) > 5) { this.down.moved = true; this.captureOverlayTouches(); }
      if (!this.down.moved) return; // the anchor stays, so the first 5 px are not lost
      this.rig.push(touchPan(p.x - this.tlast.x, p.y - this.tlast.y, this.rig.cur, this.rig.camera.fov, h), GLIDE_RATE);
      this.tlast = { ...p };
    } else if (this.tmode === 'pair') {
      const [a, b] = [...this.touches.values()];
      const n = pairOf(a, b), o = this.pair;
      this.rig.nudge({ r: pinchFactor(o.d, n.d), yaw: twistDelta(o.a, n.a) }, true, GLIDE_RATE);
      this.rig.push(touchOrbit(n.mx - o.mx, n.my - o.my, h), GLIDE_RATE);
      this.pair = n;
    } else return;
    this.hooks.manual();
    this.hooks.wake();
  };

  private onTouchUp = (e: PointerEvent) => {
    if (e.pointerType !== 'touch' || !this.touches.has(e.pointerId)) return;
    const p = this.touches.get(e.pointerId);
    this.touches.delete(e.pointerId);
    this.onOverlay.delete(e.pointerId);
    if (this.el.hasPointerCapture(e.pointerId)) this.el.releasePointerCapture(e.pointerId);
    // a tap picks on the canvas only when it started there; a tap on an overlay is the overlay's own click
    const tap = !this.touches.size && p && e.type === 'pointerup' && !this.down.moved && performance.now() - this.down.t < 600;
    if (tap && this.down.canvas) this.hooks.click(p.x, p.y);
    this.touchRestart();
    this.hooks.wake();
  };

  private panTo(x: number, y: number) {
    if (!this.grab) return;
    const now = this.ground(x, y);
    if (!now) return;
    this.rig.nudge(panStep(this.grab, now, this.rig.axes(), this.panInvert));
    this.rig.apply();
    // step by step: re-anchor to the ground under the pointer (an inverted axis would otherwise run away from a fixed anchor)
    this.grab = this.ground(x, y) ?? now;
  }

  private onMove = (e: PointerEvent) => {
    if (e.pointerType === 'touch') return; // onTouchMove on the map container
    const prev = this.pointers.get(e.pointerId);
    if (!prev) { if (e.buttons === 0 && e.pointerType === 'mouse') { const q = this.local(e); this.hooks.hover?.(q.x, q.y); } return; }
    const p = this.local(e);
    this.pointers.set(e.pointerId, p);
    if (Math.hypot(p.x - this.down.x, p.y - this.down.y) > 5) this.down.moved = true;
    if (!this.down.moved) return;
    this.hooks.manual();
    if (this.mode === 'rotate') {
      const { yaw: dyaw, pitch: dpitch } = dragRotation(p.x - prev.x, p.y - prev.y, this.invert);
      this.rig.nudge({ yaw: dyaw, pitch: dpitch });
      this.vel = { yaw: dyaw, pitch: dpitch };
    } else if (this.mode === 'pan') {
      this.panTo(p.x, p.y);
    }
    this.hooks.wake();
  };

  private onUp = (e: PointerEvent) => {
    if (e.pointerType === 'touch') return; // onTouchUp on the map container
    const p = this.pointers.get(e.pointerId);
    this.pointers.delete(e.pointerId);
    if (this.el.hasPointerCapture(e.pointerId)) this.el.releasePointerCapture(e.pointerId);
    if (p && !this.down.moved && performance.now() - this.down.t < 600 && e.button !== 2) this.hooks.click(p.x, p.y);
    if (this.mode === 'rotate' && this.down.moved) this.rig.push({ yaw: this.vel.yaw * 8, pitch: this.vel.pitch * 8 });
    this.mode = 'none';
    this.grab = null;
    this.hooks.wake();
  };

  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    if (!this.enabled) return;
    const dy = e.deltaMode === 1 ? e.deltaY * 30 : e.deltaY;
    const factor = Math.exp(Math.max(-300, Math.min(300, dy)) * 0.0018);
    this.rig.zoomAt(factor, this.ground(e.offsetX, e.offsetY));
    this.hooks.manual();
    this.hooks.wake();
  };

  private onKey = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 'escape') { this.hooks.escape(); return; }
    if (!this.enabled) return;
    if (k === 'home') { e.preventDefault(); this.hooks.home(); return; }
    if (['w', 'a', 's', 'd', 'q', 'e', 'r', 'f', '+', '=', '-', '_', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'pageup', 'pagedown'].includes(k)) {
      if (k.startsWith('arrow') || k.startsWith('page')) e.preventDefault();
      this.keys.add(k);
      this.hooks.manual();
      this.hooks.wake();
    }
  };

  get active(): boolean { return this.keys.size > 0 || this.mode !== 'none' || this.tmode !== 'none'; }

  /** Continuous keyboard movement. */
  update(dt: number): void {
    if (!this.keys.size) return;
    const k = this.keys;
    const { fx, fz, rx, rz } = this.rig.axes();
    const speed = this.rig.cur.r * 0.9 * dt;
    let f = 0, s = 0;
    if (k.has('w') || k.has('arrowup')) f += 1;
    if (k.has('s') || k.has('arrowdown')) f -= 1;
    if (k.has('d') || k.has('arrowright')) s += 1;
    if (k.has('a') || k.has('arrowleft')) s -= 1;
    const d: { tx: number; tz: number; yaw: number; pitch: number; r: number } = {
      tx: (fx * f + rx * s) * speed, tz: (fz * f + rz * s) * speed, yaw: 0, pitch: 0, r: 1,
    };
    const rot = keyRotation({ q: k.has('q'), e: k.has('e'), r: k.has('r') || k.has('pageup'), f: k.has('f') || k.has('pagedown') }, this.invert);
    d.yaw += rot.yaw * dt;
    d.pitch += rot.pitch * dt;
    if (k.has('+') || k.has('=')) d.r *= Math.exp(-1.6 * dt);
    if (k.has('-') || k.has('_')) d.r *= Math.exp(1.6 * dt);
    this.rig.nudge(d);
  }
}
