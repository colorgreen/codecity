// "Po" of a refactor proposal: estates that exist only in the town after the PR outlined in green, and the lots the
// moved (yellow) and deleted (red) buildings leave, as empty lots with a faint outline. With colours per area (the
// estate split: the colour of the plan's row) the outline takes that colour and the plate a light wash of it, so the
// new estates stay readable from the whole island. Three draw calls at most.
import * as THREE from 'three';
import type { Area, Rect } from '../types';
import type { EmptyLot } from '../logic/after';
import { plotRing, plotTop } from './areas';
import { ribbon, type XZ } from '../logic/polyline';
import { roundedRect } from '../logic/coast';
import { flatGeometry, polygonOffset, pushColor } from './flat';
import { CHANGE_STYLE } from '../logic/changes';
import { TILE_H } from './levels';

/** Triangles of a convex ring (a rounded plate) as a fan from its first point. */
function fan(ring: readonly XZ[]): XZ[] {
  const out: XZ[] = [];
  for (let i = 1; i + 1 < ring.length; i++) out.push(ring[0], ring[i], ring[i + 1]);
  return out;
}

export class AfterLayer {
  group = new THREE.Group();
  private meshes: THREE.Mesh[] = [];
  private mat = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
  // the wash on a plate stays under the buildings (depth tested, never written)
  private washMat = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthTest: true, depthWrite: false, side: THREE.DoubleSide, ...polygonOffset(-2) });
  private key = '';

  /** Outline these new estates and empty lots (empty lists clear the layer); `colors`: area id -> colour of its
   *  outline and wash (else the green of a new estate, no wash). */
  set(newAreas: readonly Area[], empty: readonly EmptyLot[], colors?: ReadonlyMap<string, number>): void {
    const key = newAreas.map((a) => [a.id, colors?.get(a.id) ?? '', a.rect.x, a.rect.z, a.rect.w, a.rect.d].join(':')).join(',') + '#' + empty.map((e) => e.path).join(',');
    if (key === this.key) return;
    this.key = key;
    for (const m of this.meshes) { this.group.remove(m); m.geometry.dispose(); }
    this.meshes = [];
    const tris: XZ[] = [], rgba: number[] = [], wash: XZ[] = [], wc: number[] = [];
    for (const a of newAreas) {
      const c = colors?.get(a.id);
      const ring = plotRing(a, 0.15);
      const t = ribbon([...ring, ring[0], ring[1]], c === undefined ? 0.8 : 1.4);
      tris.push(...t);
      pushColor(rgba, c ?? CHANGE_STYLE.added.color, 0.95, t.length);
      if (c !== undefined) {
        const f = fan(ring);
        wash.push(...f);
        pushColor(wc, c, 0.2, f.length);
      }
    }
    if (wash.length) this.add(flatGeometry(wash, Math.max(...newAreas.map((a) => plotTop(a.depth))) + 0.02, wc), 4, this.washMat);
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

  private add(g: THREE.BufferGeometry, order: number, mat: THREE.Material = this.mat): void {
    const m = new THREE.Mesh(g, mat);
    m.renderOrder = order;
    m.raycast = () => {};
    this.group.add(m);
    this.meshes.push(m);
  }

  dispose(): void {
    for (const m of this.meshes) m.geometry.dispose();
    this.mat.dispose();
    this.washMat.dispose();
  }
}
