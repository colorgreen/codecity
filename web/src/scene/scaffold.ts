// Construction sites on changed buildings during a turn: a pale pad, a scaffolding cage around the model and a crane
// at the lot corner, in the blue of work in progress (visible from the overview). They rise with the step and come down after acceptance.
import * as THREE from 'three';
import type { Building } from '../types';
import { setTRS, unitBox } from './geometries';
import { scaffoldTexture } from './textures';
import { TILE_H } from './levels';
import { modelScale, modelTop } from '../logic/kinds';
import { ModelBuilder } from './models';

/** Crane in a unit frame: mast up to y = 1 at the origin, jib along +x to x = 1. */
function craneGeometry(): THREE.BufferGeometry {
  const m = new ModelBuilder();
  const Y = 0x3b78c4, D = 0x4a4d52;
  m.box(0, 0, 0, 0.07, 1.0, 0.07, Y);
  for (let i = 1; i < 6; i++) m.box(0, i / 6, 0, 0.085, 0.012, 0.085, D);
  m.box(0, 0.98, 0, 0.1, 0.06, 0.1, D);
  m.box(0.37, 1.0, 0, 1.26, 0.045, 0.05, Y);
  m.box(-0.2, 0.94, 0, 0.12, 0.08, 0.08, D);
  m.add(new THREE.ConeGeometry(0.05, 0.2, 4), Y, new THREE.Matrix4().makeTranslation(0, 1.12, 0));
  m.box(0.82, 0.62, 0, 0.008, 0.38, 0.008, D);
  m.box(0.82, 0.58, 0, 0.05, 0.05, 0.05, D);
  return m.build();
}

export class ScaffoldLayer {
  group = new THREE.Group();
  private cage: THREE.InstancedMesh;
  private crane: THREE.InstancedMesh;
  private pad: THREE.InstancedMesh;
  private progress = new Map<number, number>();
  private target = new Map<number, number>();
  private order: number[] = [];

  constructor(private buildings: Building[], private instant: () => boolean) {
    const n = Math.max(1, buildings.length);
    const tex = scaffoldTexture();
    const cageMat = new THREE.MeshLambertMaterial({ map: tex, transparent: true, alphaTest: 0.35, side: THREE.DoubleSide, color: 0xffffff, emissive: 0x0b1a30 });
    this.cage = new THREE.InstancedMesh(unitBox(), cageMat, n);
    this.crane = new THREE.InstancedMesh(craneGeometry(), new THREE.MeshLambertMaterial({ vertexColors: true, emissive: 0x08142a }), n);
    this.pad = new THREE.InstancedMesh(unitBox(), new THREE.MeshLambertMaterial({ color: 0xc9d3de }), n);
    for (const [m, name] of [[this.cage, 'scaffold'], [this.crane, 'crane'], [this.pad, 'site']] as const) {
      m.count = 0;
      m.frustumCulled = false;
      m.name = name;
      m.visible = false;
      this.group.add(m);
    }
  }

  /** The cage (kept for callers that add the layer by its main mesh). */
  get mesh(): THREE.InstancedMesh { return this.cage; }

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
    const q = new THREE.Quaternion(), m = new THREE.Matrix4(), up = new THREE.Vector3(0, 1, 0);
    // one crane per estate (on its largest site) keeps busy estates readable
    const craneOf = new Map<string, number>();
    for (const bi of this.progress.keys()) {
      const b = this.buildings[bi], cur = craneOf.get(b.areaId);
      if (cur === undefined || b.w > this.buildings[cur].w) craneOf.set(b.areaId, bi);
    }
    let cranes = 0;
    for (const [bi, p] of this.progress) {
      if (p <= 0.001 && (this.target.get(bi) ?? 0) === 0) { this.progress.delete(bi); this.target.delete(bi); continue; }
      const b = this.buildings[bi];
      const i = this.order.length;
      const cx = b.x + b.w / 2, cz = b.z + b.d / 2;
      const s = modelScale(b), top = modelTop(b);
      const e = Math.max(0.02, p);
      setTRS(this.pad, i, cx, TILE_H - 0.05, cz, b.w + 1.6, 0.1, b.d + 1.6);
      setTRS(this.cage, i, cx, TILE_H, cz, b.w + 0.7, (top + 0.5) * e, b.d + 0.7);
      // crane at the south-west lot corner, jib over the building
      const H = Math.max(top + s * 0.9, 6) * e, L = Math.max(b.w, b.d) * 1.15 + 1.5;
      q.setFromAxisAngle(up, Math.PI / 4 + (bi % 3) * 0.25 - 0.25);
      if (craneOf.get(b.areaId) === bi) {
        m.compose(new THREE.Vector3(b.x - 0.5, TILE_H, b.z + b.d + 0.5), q, new THREE.Vector3(L, H, L));
        this.crane.setMatrixAt(cranes++, m);
      }
      this.order.push(bi);
    }
    for (const mesh of [this.cage, this.crane, this.pad]) {
      mesh.count = mesh === this.crane ? cranes : this.order.length;
      mesh.visible = mesh.count > 0;
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  dispose(): void {
    for (const mesh of [this.cage, this.crane, this.pad]) {
      mesh.geometry.dispose();
      const mat = mesh.material as THREE.MeshLambertMaterial;
      mat.map?.dispose();
      mat.dispose();
      mesh.dispose();
    }
  }
}
