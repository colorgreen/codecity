// What a PR changes in the plan, on the map (a turn): every new, removed or changed dependency and every new use of
// a resource as a conduit along its points in the change colours (green new, red removed and dashed, blue changed),
// with static direction marks. A flagged one (a cycle, a forbidden direction, a bypass) lies in a wide warning glow
// that keeps a minimum width on screen, so it cannot be missed in the whole-PR view. The icons and sentences stand as
// map signs (app/sceneSync.ts). One mesh of glows, one of casings, one of cores and one of marks.
import * as THREE from 'three';
import { bandTriangles, chevronTriangles, flowOffsets, offsetPolyline } from '../logic/flows';
import { planColor, type PlanLine } from '../logic/planChanges';
import { dashes, type XZ } from '../logic/polyline';
import { flatGeometry, polygonOffset, pushColor } from './flat';
import { FLOW_Y } from './flows';

export const PLAN_WARN_COL = 0xd8362f;
/** the glow around a warning: brighter than the casing so it reads on grass and on roads alike */
const PLAN_GLOW_COL = 0xff3326;
const WIDTH = 1.5;

export class PlanChangeLayer {
  group = new THREE.Group();
  private glow: THREE.Mesh;
  private casing: THREE.Mesh;
  private core: THREE.Mesh;
  private marks: THREE.Mesh;
  private keep: { dispose(): void }[] = [];
  private lines: PlanLine[] = [];
  private focus: string | null = null;
  private scale = 1;
  private key = '';

  constructor() {
    const mat = (f: number) => this.k(new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide, ...polygonOffset(f) }));
    this.glow = new THREE.Mesh(new THREE.BufferGeometry(), mat(-9));
    this.casing = new THREE.Mesh(new THREE.BufferGeometry(), mat(-10));
    this.core = new THREE.Mesh(new THREE.BufferGeometry(), mat(-11));
    this.marks = new THREE.Mesh(new THREE.BufferGeometry(), mat(-12));
    [this.glow, this.casing, this.core, this.marks].forEach((m, i) => { m.renderOrder = 8 + i; m.raycast = () => {}; this.group.add(m); });
    this.group.name = 'plan-changes';
  }

  private k<T extends { dispose(): void }>(x: T): T { this.keep.push(x); return x; }

  /** Show these lines (empty clears); `focus` is the key of a line picked from the card (it stays bright). */
  set(lines: PlanLine[], focus: string | null): void {
    const key = lines.map((l) => `${l.key}:${l.status}:${l.warn}:${l.points.length}`).join('|') + '#' + focus;
    if (key === this.key) return;
    this.key = key;
    this.lines = lines;
    this.focus = focus;
    this.build();
  }

  /** Conduits widen from far away (as the dependency bands do); true when rebuilt. */
  setDetail(ppm: number): boolean {
    const want = Math.min(6, Math.max(1, 3 / (Math.max(0.05, ppm) * 0.45)));
    const scale = [1, 1.25, 1.6, 2, 2.5, 3.2, 4, 5, 6].find((x) => x >= want * 0.95) ?? 6;
    if (scale === this.scale) return false;
    this.scale = scale;
    if (this.lines.length) this.build();
    return true;
  }

  private build(): void {
    const s = this.scale, w = WIDTH * s;
    const offsets = flowOffsets(this.lines.map((l) => ({ id: l.key, points: l.points, width: w, weight: l.warn ? 99 : 1 })));
    const glow: XZ[] = [], casing: XZ[] = [], core: XZ[] = [], marks: XZ[] = [];
    const gC: number[] = [], cC: number[] = [], kC: number[] = [], mC: number[] = [];
    for (const l of this.lines) {
      const off = offsets.get(l.key) ?? [0];
      const dim = !!this.focus && this.focus !== l.key;
      const col = planColor(l.status);
      if (l.warn) {
        const g = bandTriangles(l.points, off, w * 3.6);
        glow.push(...g);
        pushColor(gC, PLAN_GLOW_COL, dim ? 0.15 : 0.6, g.length);
      }
      const c = bandTriangles(l.points, off, w + 0.6 * s);
      casing.push(...c);
      pushColor(cC, l.warn ? PLAN_WARN_COL : 0x1f1c19, dim ? 0.2 : 0.9, c.length);
      // a removed dependency is a dashed conduit: it was there, it goes away
      const k = l.status === 'removed' ? dashes(offsetPolyline(l.points, off), 3.2 * s, 1.8 * s, w) : bandTriangles(l.points, off, w);
      core.push(...k);
      pushColor(kC, col, dim ? 0.3 : 1, k.length);
      const m = chevronTriangles(l.points, off, w, 7 * s);
      marks.push(...m);
      pushColor(mC, 0xffffff, dim ? 0.2 : 0.95, m.length);
    }
    const swap = (m: THREE.Mesh, tris: XZ[], c: number[], y: number) => {
      m.geometry.dispose();
      m.geometry = flatGeometry(tris, y, c);
      m.visible = tris.length > 0;
    };
    swap(this.glow, glow, gC, FLOW_Y + 0.03);
    swap(this.casing, casing, cC, FLOW_Y + 0.04);
    swap(this.core, core, kC, FLOW_Y + 0.05);
    swap(this.marks, marks, mC, FLOW_Y + 0.06);
  }

  dispose(): void {
    for (const m of [this.glow, this.casing, this.core, this.marks]) m.geometry.dispose();
    for (const d of this.keep) d.dispose();
  }
}
