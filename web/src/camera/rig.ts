// Camera rig: target on the ground, distance, yaw (0 = looking north, -Z) and pitch (0 = top-down).
import * as THREE from 'three';

export interface View { tx: number; tz: number; r: number; yaw: number; pitch: number }
export interface Bounds { minX: number; minZ: number; maxX: number; maxZ: number }

export const PITCH_MAX = 1.47;
const MIN_R = 7;
const MIN_EYE = 2.2;

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

export class CameraRig {
  cur: View;
  goal: View;
  /** smoothing rate while flying (1/s); damping rate otherwise */
  private rate = 10;
  private ray = new THREE.Raycaster();
  private plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  maxR = 600;

  constructor(public camera: THREE.PerspectiveCamera, private bounds: Bounds) {
    this.cur = this.home();
    this.goal = { ...this.cur };
    this.setBounds(bounds);
  }

  setBounds(b: Bounds): void {
    this.bounds = b;
    const span = Math.max(b.maxX - b.minX, b.maxZ - b.minZ, 50);
    this.maxR = span * 1.9;
    this.camera.far = span * 8;
    this.camera.updateProjectionMatrix();
  }

  /** Whole land, slightly tilted (`aspect`: of the visible part of the map). */
  home(aspect = this.camera.aspect): View {
    const b = this.bounds;
    const span = Math.max(b.maxX - b.minX, (b.maxZ - b.minZ) * 1.3, 50);
    const a = aspect || 1.6;
    const k = a < 1.4 ? Math.min(3.2, 1.4 / a) : 1; // narrow screens need more distance
    return { tx: (b.minX + b.maxX) / 2, tz: (b.minZ + b.maxZ) / 2 + span * 0.03, r: span * 0.82 * k, yaw: 0, pitch: 0.72 };
  }

  clamp(v: View): View {
    const b = this.bounds;
    const mx = (b.maxX - b.minX) * 0.15 + 20, mz = (b.maxZ - b.minZ) * 0.15 + 20;
    // the whole land must stay reachable on a narrow portrait screen, too
    const r = Math.min(Math.max(this.maxR, this.home().r * 1.05), Math.max(MIN_R, v.r));
    // keep the eye above the ground
    const pMax = Math.min(PITCH_MAX, Math.acos(Math.min(1, MIN_EYE / r)));
    return {
      tx: Math.min(b.maxX + mx, Math.max(b.minX - mx, v.tx)),
      tz: Math.min(b.maxZ + mz, Math.max(b.minZ - mz, v.tz)),
      r, yaw: v.yaw, pitch: Math.min(pMax, Math.max(0, v.pitch)),
    };
  }

  /** Immediate change of both current and goal (direct manipulation); `rate` damps what is still pending. */
  nudge(d: Partial<View>, relative = true, rate = 10): void {
    const apply = (v: View): View => this.clamp({
      tx: relative ? v.tx + (d.tx ?? 0) : d.tx ?? v.tx, tz: relative ? v.tz + (d.tz ?? 0) : d.tz ?? v.tz,
      r: relative ? v.r * (d.r ?? 1) : d.r ?? v.r, yaw: relative ? v.yaw + (d.yaw ?? 0) : d.yaw ?? v.yaw,
      pitch: relative ? v.pitch + (d.pitch ?? 0) : d.pitch ?? v.pitch,
    });
    this.cur = apply(this.cur);
    this.goal = apply(this.goal);
    this.rate = rate;
  }

  /** Smooth change of the goal only (damped at `rate`, 1/s). */
  push(d: Partial<View>, rate = 10): void {
    const g = this.goal;
    this.goal = this.clamp({ tx: g.tx + (d.tx ?? 0), tz: g.tz + (d.tz ?? 0), r: g.r * (d.r ?? 1), yaw: g.yaw + (d.yaw ?? 0), pitch: g.pitch + (d.pitch ?? 0) });
    this.rate = rate;
  }

  /** Zoom by factor keeping the ground point under the cursor fixed. */
  zoomAt(factor: number, p: THREE.Vector3 | null, immediate = false): void {
    const base = immediate ? this.cur : this.goal;
    const r = Math.min(this.maxR, Math.max(MIN_R, base.r * factor));
    const f = r / base.r;
    const px = p ? p.x : base.tx, pz = p ? p.z : base.tz;
    const next = this.clamp({ ...base, r, tx: px + (base.tx - px) * f, tz: pz + (base.tz - pz) * f });
    if (immediate) this.cur = { ...next };
    this.goal = next;
    this.rate = 12;
  }

  flyTo(v: Partial<View>, instant: boolean): void {
    const g = this.clamp({ ...this.goal, ...v });
    // shortest way round
    g.yaw = this.cur.yaw + wrap(g.yaw - this.cur.yaw);
    this.goal = g;
    this.rate = 3.2;
    if (instant) this.cur = { ...g };
  }

  get moving(): boolean {
    const a = this.cur, b = this.goal;
    return Math.abs(a.tx - b.tx) + Math.abs(a.tz - b.tz) > 0.01 || Math.abs(a.r - b.r) > 0.01 ||
      Math.abs(a.yaw - b.yaw) > 1e-4 || Math.abs(a.pitch - b.pitch) > 1e-4;
  }

  update(dt: number): void {
    if (this.moving) {
      const k = 1 - Math.exp(-dt * this.rate);
      const a = this.cur, b = this.goal;
      this.cur = {
        tx: a.tx + (b.tx - a.tx) * k, tz: a.tz + (b.tz - a.tz) * k, r: a.r + (b.r - a.r) * k,
        yaw: a.yaw + (b.yaw - a.yaw) * k, pitch: a.pitch + (b.pitch - a.pitch) * k,
      };
      if (!this.moving) this.cur = { ...this.goal };
    }
    this.apply();
  }

  apply(): void {
    const { tx, tz, r, yaw, pitch } = this.cur;
    const c = this.camera;
    c.position.set(tx + r * Math.sin(pitch) * Math.sin(yaw), r * Math.cos(pitch), tz + r * Math.sin(pitch) * Math.cos(yaw));
    c.rotation.order = 'YXZ';
    c.rotation.set(-(Math.PI / 2 - pitch), yaw, 0);
    c.near = Math.max(0.5, r / 200);
    c.updateProjectionMatrix();
    c.updateMatrixWorld();
  }

  /** Ground point under normalised device coordinates, or null when looking at the sky. */
  groundAt(ndcX: number, ndcY: number): THREE.Vector3 | null {
    this.ray.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.camera);
    const p = new THREE.Vector3();
    const hit = this.ray.ray.intersectPlane(this.plane, p);
    if (!hit) return null;
    if (p.distanceTo(this.camera.position) > this.maxR * 2.5) return null;
    return p;
  }

  /** Unit vectors on the ground: forward (screen up) and right. */
  axes(): { fx: number; fz: number; rx: number; rz: number } {
    const y = this.cur.yaw;
    return { fx: -Math.sin(y), fz: -Math.cos(y), rx: Math.cos(y), rz: -Math.sin(y) };
  }
}
