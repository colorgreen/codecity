// Scaffolding that rises around changed buildings during a turn and comes down when the work is accepted.
import * as THREE from 'three';
import type { Building } from '../types';
import { setTRS, unitBox } from './geometries';
import { scaffoldTexture } from './textures';
import { TILE_H } from './cities';

export class ScaffoldLayer {
  mesh: THREE.InstancedMesh;
  private progress = new Map<number, number>();
  private target = new Map<number, number>();
  private order: number[] = [];

  constructor(private buildings: Building[], private instant: () => boolean) {
    const tex = scaffoldTexture();
    const mat = new THREE.MeshLambertMaterial({ map: tex, transparent: true, alphaTest: 0.4, side: THREE.DoubleSide, color: 0xffe0a8 });
    this.mesh = new THREE.InstancedMesh(unitBox(), mat, Math.max(1, buildings.length));
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.name = 'scaffold';
  }

  /** Buildings (indexes) that should carry scaffolding. */
  set(indexes: Iterable<number>): void {
    const want = new Set(indexes);
    for (const bi of want) {
      this.target.set(bi, 1);
      if (!this.progress.has(bi)) this.progress.set(bi, this.instant() ? 1 : 0);
    }
    for (const bi of this.progress.keys()) if (!want.has(bi)) this.target.set(bi, 0);
    if (this.instant()) for (const [bi, t] of this.target) this.progress.set(bi, t);
    this.layout();
  }

  /** Advance the animation; true while something still moves. */
  update(dt: number): boolean {
    let moving = false;
    for (const [bi, p] of this.progress) {
      const t = this.target.get(bi) ?? 0;
      if (p === t) continue;
      const np = t > p ? Math.min(t, p + dt * 1.4) : Math.max(t, p - dt * 1.8);
      this.progress.set(bi, np);
      moving = true;
    }
    if (moving) this.layout();
    return moving;
  }

  private layout(): void {
    this.order = [];
    for (const [bi, p] of this.progress) {
      if (p <= 0.001 && (this.target.get(bi) ?? 0) === 0) { this.progress.delete(bi); this.target.delete(bi); continue; }
      const b = this.buildings[bi];
      const i = this.order.length;
      const h = (b.h + 1.2) * Math.max(0.02, p);
      setTRS(this.mesh, i, b.x + b.w / 2, TILE_H, b.z + b.d / 2, b.w + 1.2, h, b.d + 1.2);
      this.order.push(bi);
    }
    this.mesh.count = this.order.length;
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    const m = this.mesh.material as THREE.MeshLambertMaterial;
    m.map?.dispose();
    m.dispose();
    this.mesh.dispose();
  }
}
