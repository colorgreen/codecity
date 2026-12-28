// "Po" of a refactor proposal: estates that exist only in the town after the PR outlined in green, and the lots the
// moved (yellow) and deleted (red) buildings leave, as empty lots with a faint outline. Two draw calls at most.
import * as THREE from 'three';
import type { Area, Rect } from '../types';
import type { EmptyLot } from '../logic/after';
import { plotRing, plotTop } from './areas';
import { ribbon, type XZ } from '../logic/polyline';
import { roundedRect } from '../logic/coast';
import { flatGeometry, pushColor } from './flat';
import { CHANGE_STYLE } from '../logic/changes';
import { TILE_H } from './levels';

export class AfterLayer {
  group = new THREE.Group();
  private meshes: THREE.Mesh[] = [];
  private mat = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
  private key = '';

  /** Outline these new estates and empty lots (empty lists clear the layer). */
  set(newAreas: readonly Area[], empty: readonly EmptyLot[]): void {
    const key = newAreas.map((a) => a.id).join(',') + '#' + empty.map((e) => e.path).join(',');
    if (key === this.key) return;
    this.key = key;
    for (const m of this.meshes) { this.group.remove(m); m.geometry.dispose(); }
    this.meshes = [];
    const tris: XZ[] = [], rgba: number[] = [];
    for (const a of newAreas) {
      const ring = plotRing(a, 0.15);
      const t = ribbon([...ring, ring[0], ring[1]], 0.8);
      tris.push(...t);
      pushColor(rgba, CHANGE_STYLE.added.color, 0.95, t.length);
    }
    if (tris.length) this.add(flatGeometry(tris, Math.max(...newAreas.map((a) => plotTop(a.depth))) + 1.0, rgba), 6);
    const lt: XZ[] = [], lc: number[] = [];
    for (const e of empty) {
      const r: Rect = { x: e.rect.x - 0.6, z: e.rect.z - 0.6, w: e.rect.w + 1.2, d: e.rect.d + 1.2 };
      const ring = roundedRect(r, 0.8, 3);
      const t = ribbon([...ring, ring[0], ring[1]], 0.32);
      lt.push(...t);
      pushColor(lc, CHANGE_STYLE[e.status === 'deleted' ? 'deleted' : 'renamed'].color, 0.7, t.length);
    }
    if (lt.length) this.add(flatGeometry(lt, TILE_H + 0.08, lc), 5);
  }

  private add(g: THREE.BufferGeometry, order: number): void {
    const m = new THREE.Mesh(g, this.mat);
    m.renderOrder = order;
    m.raycast = () => {};
    this.group.add(m);
    this.meshes.push(m);
  }

  dispose(): void {
    for (const m of this.meshes) m.geometry.dispose();
    this.mat.dispose();
  }
}
