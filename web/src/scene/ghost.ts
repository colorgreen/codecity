// The ghost of an estate being moved by hand: its outline, its sub-estates and flat building footprints, drawn over
// everything in green where it may stand and in red where it may not. One group positioned at the area's new corner.
import * as THREE from 'three';
import type { Rect } from '../types';
import { roundedRect } from '../logic/coast';
import { ribbon, type XZ } from '../logic/polyline';
import { flatGeometry } from './flat';

const OK = 0x2fbf5a, BAD = 0xe0453a;

export class GhostLayer {
  group = new THREE.Group();
  private line = new THREE.MeshBasicMaterial({ color: OK, transparent: true, opacity: 0.95, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
  private fill = new THREE.MeshBasicMaterial({ color: OK, transparent: true, opacity: 0.16, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
  private foot = new THREE.MeshBasicMaterial({ color: OK, transparent: true, opacity: 0.55, depthTest: false, depthWrite: false, side: THREE.DoubleSide });

  constructor() { this.group.visible = false; this.group.renderOrder = 20; }

  /** Build the ghost for an area's shape (relative to its minimum corner). */
  show(shape: { areas: (Rect & { depth: number })[]; buildings: Rect[] }): void {
    this.clear();
    const ring = (r: Rect, k: number): XZ[] => roundedRect({ x: r.x + k, z: r.z + k, w: r.w - 2 * k, d: r.d - 2 * k }, Math.min(5, Math.min(r.w, r.d) / 3), 5);
    const lines: XZ[] = [], fills: XZ[] = [], foots: XZ[] = [];
    for (const a of shape.areas) {
      const p = ring(a, 0.2);
      lines.push(...ribbon([...p, p[0], p[1]], a.depth === 0 ? 0.9 : 0.4));
      if (a.depth === 0) for (let i = 0; i < p.length; i++) fills.push([a.x + a.w / 2, a.z + a.d / 2], p[i], p[(i + 1) % p.length]);
    }
    for (const b of shape.buildings) foots.push([b.x, b.z], [b.x + b.w, b.z], [b.x + b.w, b.z + b.d], [b.x, b.z], [b.x + b.w, b.z + b.d], [b.x, b.z + b.d]);
    const add = (tris: XZ[], y: number, mat: THREE.Material, order: number) => {
      if (!tris.length) return;
      const m = new THREE.Mesh(flatGeometry(tris, y), mat);
      m.renderOrder = order;
      m.raycast = () => {};
      m.frustumCulled = false;
      this.group.add(m);
    };
    add(fills, 0.9, this.fill, 20);
    add(foots, 1.0, this.foot, 21);
    add(lines, 1.1, this.line, 22);
    this.group.visible = true;
  }

  /** Put the ghost with its minimum corner at (x, z), green when allowed. */
  place(x: number, z: number, ok: boolean): void {
    this.group.position.set(x, 0, z);
    for (const m of [this.line, this.fill, this.foot]) m.color.setHex(ok ? OK : BAD);
  }

  hide(): void { this.clear(); this.group.visible = false; }

  private clear(): void {
    for (const o of [...this.group.children]) { (o as THREE.Mesh).geometry.dispose(); this.group.remove(o); }
  }

  dispose(): void { this.clear(); this.line.dispose(); this.fill.dispose(); this.foot.dispose(); }
}
