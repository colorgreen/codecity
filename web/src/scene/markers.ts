// Selection ring, highlight rings (readers, writers, callers) and persistent pennants after a turn.
import * as THREE from 'three';
import type { Building } from '../types';
import { setTRS, unitBox, unitRing } from './geometries';
import { TILE_H } from './levels';
import { modelScale, modelTop } from '../logic/kinds';
import { ribbon } from '../logic/polyline';
import { roundedRect } from '../logic/coast';
import { flatGeometry } from './flat';

const CAP = 400;

export class MarkerLayer {
  group = new THREE.Group();
  private sel: THREE.Mesh;
  private rings: THREE.InstancedMesh;
  private poles: THREE.InstancedMesh;
  private flags: THREE.InstancedMesh;

  constructor(private buildings: Building[]) {
    this.sel = new THREE.Mesh(unitRing(), new THREE.MeshBasicMaterial({ color: 0xffd21f, side: THREE.DoubleSide, depthTest: false, transparent: true }));
    this.sel.renderOrder = 5;
    this.sel.visible = false;
    this.rings = new THREE.InstancedMesh(unitRing(), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, depthTest: false, transparent: true, opacity: 0.9 }), CAP);
    this.rings.renderOrder = 4;
    this.rings.count = 0;
    this.rings.frustumCulled = false;
    this.poles = new THREE.InstancedMesh(unitBox(), new THREE.MeshLambertMaterial({ color: 0x5a5752 }), CAP);
    this.flags = new THREE.InstancedMesh(unitBox(), new THREE.MeshLambertMaterial({ color: 0xffffff }), CAP);
    for (const m of [this.poles, this.flags]) { m.count = 0; m.frustumCulled = false; }
    this.group.add(this.sel, this.rings, this.poles, this.flags);
  }

  private lot: THREE.Mesh | null = null;
  private lotFor = -1;
  select(bi: number | null, at?: { x: number; z: number; r: number }): void {
    const b = bi !== null ? this.buildings[bi] : null;
    // a homestead (house with annexes): a light outline of its footprint, not a ring around its longest side
    if (b && b.annexes.length) {
      this.sel.visible = false;
      if (this.lotFor !== bi) {
        if (this.lot) { this.group.remove(this.lot); this.lot.geometry.dispose(); }
        const pad = 0.35, r = { x: b.x - pad, z: b.z - pad, w: b.w + 2 * pad, d: b.d + 2 * pad };
        const ring = roundedRect(r, 0.6, 3);
        this.lot = new THREE.Mesh(flatGeometry(ribbon([...ring, ring[0], ring[1]], 0.22), TILE_H + 0.06), this.sel.material as THREE.Material);
        this.lot.renderOrder = 5;
        this.lot.raycast = () => {};
        this.group.add(this.lot);
        this.lotFor = bi!;
      }
      this.lot!.visible = true;
      return;
    }
    if (this.lot) this.lot.visible = false;
    if (bi === null && !at) { this.sel.visible = false; return; }
    const x = b ? b.x + b.w / 2 : at!.x, z = b ? b.z + b.d / 2 : at!.z;
    const r = b ? Math.max(b.w, b.d) : at!.r;
    this.sel.position.set(x, TILE_H + 0.06, z);
    this.sel.scale.set(r, 1, r);
    this.sel.visible = true;
  }

  /** Coloured rings under buildings: map building index -> colour. */
  ring(colors: Map<number, number>): void {
    let i = 0;
    const c = new THREE.Color();
    for (const [bi, col] of colors) {
      if (i >= CAP) break;
      const b = this.buildings[bi];
      const r = Math.max(b.w, b.d) * 0.92;
      setTRS(this.rings, i, b.x + b.w / 2, TILE_H + 0.05, b.z + b.d / 2, r, 1, r);
      this.rings.setColorAt(i++, c.setHex(col));
    }
    this.rings.count = i;
    this.rings.instanceMatrix.needsUpdate = true;
    if (this.rings.instanceColor) this.rings.instanceColor.needsUpdate = true;
  }

  /** Small pennants on top of buildings (deferred and accepted events after acceptance). */
  pennants(list: { bi: number; color: number }[]): void {
    const c = new THREE.Color();
    const perB = new Map<number, number>();
    let i = 0;
    for (const { bi, color } of list) {
      if (i >= CAP) break;
      const b = this.buildings[bi];
      const k = perB.get(bi) ?? 0;
      perB.set(bi, k + 1);
      // a pole from the lot through the roof (never floating above a lower part of the model), flag above the top
      const x = b.x + b.w * 0.5 + (k - 0.5) * 0.9, z = b.z + b.d * 0.5, top = TILE_H + modelTop(b) + 0.3;
      const pole = 2.2 + modelScale(b) * 0.2;
      setTRS(this.poles, i, x, TILE_H, z, 0.16, top - TILE_H + pole, 0.16);
      setTRS(this.flags, i, x + 0.6, top + pole - 0.8, z, 1.2, 0.75, 0.08);
      this.flags.setColorAt(i++, c.setHex(color));
    }
    this.poles.count = this.flags.count = i;
    for (const m of [this.poles, this.flags]) m.instanceMatrix.needsUpdate = true;
    if (this.flags.instanceColor) this.flags.instanceColor.needsUpdate = true;
  }

  dispose(): void {
    for (const o of this.group.children) {
      const m = o as THREE.Mesh;
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
    }
  }
}
