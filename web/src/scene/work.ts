// Work ordered here (docs/contract.md "Work on a building"): a construction site on the building, coloured by how far
// Friday got (logic/work.ts WORK_STYLE). A fence around the lot and a tower crane at its north-east corner with a lamp
// on top; while Friday works the jib turns slowly and the lamp pulses. An order of an issue only is a notice board by
// the door, no crane. Far away the cranes and boards grow so they stay readable (MARK_MIN_PX).
import * as THREE from 'three';
import type { Building } from '../types';
import { setTRS, unitBox } from './geometries';
import { TILE_H } from './levels';
import { modelTop } from '../logic/kinds';
import { lampSize, MAST_MIN_PX, markGrow, markPlace, WORK_STYLE, type WorkPhase } from '../logic/work';

const CAP = 200;
const FENCE_H = 0.55;
const STRIPE = 0.6;
const FENCE_CAP = CAP * 80;
const DARK = 0x3a3a3e;
const WHITE = new THREE.Color(0xffffff);

interface Mark { bi: number; phase: WorkPhase }

export class WorkLayer {
  group = new THREE.Group();
  private fence: THREE.InstancedMesh;
  private mast: THREE.InstancedMesh;
  private jib: THREE.InstancedMesh;
  private lamp: THREE.InstancedMesh;
  private board: THREE.InstancedMesh;
  private post: THREE.InstancedMesh;
  private marks: Mark[] = [];
  private ppm = 0;
  private t = 0;

  constructor(private buildings: Building[], private reducedMotion: () => boolean) {
    const lit = () => new THREE.MeshLambertMaterial({ color: 0xffffff });
    this.fence = new THREE.InstancedMesh(unitBox(), lit(), FENCE_CAP);
    this.mast = new THREE.InstancedMesh(unitBox(), lit(), CAP);
    this.jib = new THREE.InstancedMesh(unitBox(), lit(), CAP);
    // the lamp is unlit: it reads as a light from far away, in any weather of the theme
    this.lamp = new THREE.InstancedMesh(unitBox(), new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false }), CAP);
    this.board = new THREE.InstancedMesh(unitBox(), lit(), CAP);
    this.post = new THREE.InstancedMesh(unitBox(), new THREE.MeshLambertMaterial({ color: DARK }), CAP * 2);
    for (const [m, name] of [[this.fence, 'work-fence'], [this.mast, 'work-crane'], [this.jib, 'work-jib'], [this.lamp, 'work-lamp'],
      [this.board, 'work-board'], [this.post, 'work-post']] as const) {
      m.count = 0;
      m.frustumCulled = false;
      m.name = name;
      m.raycast = () => {};
      m.setColorAt(0, new THREE.Color(0xffffff));      // the colour buffer exists from the start
      this.group.add(m);
    }
  }

  /** The buildings with work on them (building index and phase). */
  set(marks: Mark[]): void {
    this.marks = marks.slice(0, CAP);
    this.layout();
  }

  /** True while something should move (an implementation running and motion allowed). */
  get animated(): boolean { return !this.reducedMotion() && this.marks.some((m) => m.phase === 'running'); }

  /** Decoration tick (seconds since start): the jibs of running work turn, their lamps pulse. */
  animate(t: number): void {
    this.t = t;
    this.layout();
  }

  /** Zoom changed: the marks keep their size on screen far away. True when they changed. */
  setDetail(ppm: number): boolean {
    const old = this.ppm;
    this.ppm = ppm;
    if (!this.marks.length || Math.abs(markGrow(old, 8) - markGrow(ppm, 8)) < 0.05 && Math.abs(lampSize(old, 1) - lampSize(ppm, 1)) < 0.05) return false;
    this.layout();
    return true;
  }

  private layout(): void {
    const c = new THREE.Color();
    let f = 0, s = 0, b = 0, p = 0;
    for (const { bi, phase } of this.marks) {
      const bd = this.buildings[bi];
      if (!bd) continue;
      const st = WORK_STYLE[phase], top = modelTop(bd), at = markPlace(bd, top);
      const grow = markGrow(this.ppm, at.height);
      c.setHex(st.color);
      if (st.mark === 'sign') {
        // a notice board on two posts by the lot's north-east corner, above the roof line far away
        const h = Math.max(2.2, top * 0.6) * grow, w = 1.6 * grow;
        for (const dx of [-w * 0.4, w * 0.4]) setTRS(this.post, p++, at.mast.x + dx, TILE_H, at.mast.z, 0.12 * grow, h, 0.12 * grow);
        setTRS(this.board, b, at.mast.x, TILE_H + h - 0.9 * grow, at.mast.z, w, 0.9 * grow, 0.12 * grow);
        this.board.setColorAt(b++, c);
        continue;
      }
      // a striped barrier (phase colour and white), unlike the plain outlines of lots and lenses
      const fz = at.fence;
      const sides: [number, number, number, number][] = [[fz.x, fz.z, fz.w, 0], [fz.x, fz.z + fz.d, fz.w, 0], [fz.x, fz.z, fz.d, 1], [fz.x + fz.w, fz.z, fz.d, 1]];
      for (const [x0, z0, len, along] of sides) {
        const n = Math.max(2, Math.round(len / STRIPE));
        for (let k = 0; k < n && f < FENCE_CAP; k++) {
          const t = (k + 0.5) * (len / n), x = along ? x0 : x0 + t, z = along ? z0 + t : z0;
          setTRS(this.fence, f, x, TILE_H, z, along ? 0.14 : len / n, FENCE_H, along ? len / n : 0.14);
          this.fence.setColorAt(f++, k % 2 ? WHITE : c);
        }
      }
      const H = at.height * grow, L = at.jib * Math.min(grow, 2), run = phase === 'running' && !this.reducedMotion();
      const yaw = Math.PI * 0.75 + (run ? this.t * 0.45 : 0) + (bi % 5) * 0.2;
      const mw = Math.max(0.32 * grow, this.ppm > 0 ? MAST_MIN_PX / this.ppm : 0);
      setTRS(this.mast, s, at.mast.x, TILE_H, at.mast.z, mw, H, mw);
      this.mast.setColorAt(s, c);
      // the jib reaches over the building, its short end is the counterweight
      const cx = Math.cos(yaw), cz = -Math.sin(yaw), off = L * 0.35;
      setTRS(this.jib, s, at.mast.x + cx * off, TILE_H + H - 0.2 * grow, at.mast.z + cz * off, L * 1.3, 0.22 * grow, 0.22 * grow, yaw);
      this.jib.setColorAt(s, c);
      const pulse = run ? 1 + 0.35 * Math.max(0, Math.sin(this.t * 5)) : 1, lw = lampSize(this.ppm, grow) * pulse;
      setTRS(this.lamp, s, at.mast.x, TILE_H + H, at.mast.z, lw, lw, lw);
      this.lamp.setColorAt(s, c.setHex(phase === 'failed' ? 0xff3b2f : st.color).lerp(WHITE, run ? (pulse - 1) * 0.8 : 0));
      s++;
    }
    this.fence.count = f;
    this.mast.count = this.jib.count = this.lamp.count = s;
    this.board.count = b;
    this.post.count = p;
    for (const m of [this.fence, this.mast, this.jib, this.lamp, this.board, this.post]) {
      m.visible = m.count > 0;
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
  }

  dispose(): void {
    for (const m of [this.fence, this.mast, this.jib, this.lamp, this.board, this.post]) {
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
      m.dispose();
    }
  }
}
