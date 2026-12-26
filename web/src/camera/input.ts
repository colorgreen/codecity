// Mouse, touch and keyboard input for the camera rig.
import * as THREE from 'three';
import type { CameraRig } from './rig';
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
  private mode: 'none' | 'rotate' | 'pan' | 'touch' = 'none';
  private grab: THREE.Vector3 | null = null;
  private down = { x: 0, y: 0, t: 0, moved: false };
  private keys = new Set<string>();
  private lastPinch = { d: 0, a: 0, mx: 0, my: 0 };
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

  constructor(private el: HTMLElement, private rig: CameraRig, private hooks: InputHooks) {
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
    if (!this.enabled) return;
    this.el.setPointerCapture(e.pointerId);
    const p = this.local(e);
    this.pointers.set(e.pointerId, p);
    this.down = { x: p.x, y: p.y, t: performance.now(), moved: false };
    this.vel = { yaw: 0, pitch: 0 };
    if (this.pointers.size === 2) { this.mode = 'touch'; this.startPinch(); return; }
    this.mode = e.button === 2 || e.button === 1 || e.shiftKey ? 'pan' : 'rotate';
    if (this.mode === 'pan') this.grab = this.ground(p.x, p.y);
    this.hooks.wake();
  };

  private startPinch() {
    const [a, b] = [...this.pointers.values()];
    this.lastPinch = { d: Math.hypot(a.x - b.x, a.y - b.y), a: Math.atan2(b.y - a.y, b.x - a.x), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
    this.grab = this.ground(this.lastPinch.mx, this.lastPinch.my);
  }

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
    } else if (this.mode === 'touch' && this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y), ang = Math.atan2(b.y - a.y, b.x - a.x);
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      if (this.lastPinch.d > 0 && d > 0) this.rig.zoomAt(this.lastPinch.d / d, this.grab, true);
      this.rig.nudge({ yaw: -(ang - this.lastPinch.a) });
      this.rig.apply();
      this.panTo(mx, my);
      this.lastPinch = { d, a: ang, mx, my };
    }
    this.hooks.wake();
  };

  private onUp = (e: PointerEvent) => {
    const p = this.pointers.get(e.pointerId);
    this.pointers.delete(e.pointerId);
    if (this.el.hasPointerCapture(e.pointerId)) this.el.releasePointerCapture(e.pointerId);
    if (this.mode === 'touch') {
      if (this.pointers.size === 1) { this.mode = 'rotate'; const [q] = [...this.pointers.values()]; this.down = { ...this.down, x: q.x, y: q.y, moved: true }; }
      else if (this.pointers.size === 0) this.mode = 'none';
      return;
    }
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

  get active(): boolean { return this.keys.size > 0 || this.mode !== 'none'; }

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
