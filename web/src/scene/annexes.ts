// Annexes of homesteads (docs/contract.md, "Homesteads"): one InstancedMesh per annex kind present (garden,
// watchtower, dye vats, crates, notice board, signpost) and one for the garden beds, all with the buildings' material
// so a change of a turn tints one annex the way it tints a building. A pick on an annex picks its building. Seen from
// far away (the overview of a town and beyond) the annexes are not drawn at all: the lot still shows the homestead.
import * as THREE from 'three';
import type { AnnexKind, Building } from '../types';
import type { Theme } from './theme';
import { ANNEX_TOP, annexGeometry, bedGeometry } from './models';
import { buildingMaterial, LOD_PPM } from './buildings';
import { annexPlacement, gardenBeds, ANNEX_KINDS } from '../logic/homestead';
import { houseRect } from '../logic/kinds';

const UP = new THREE.Vector3(0, 1, 0);
/** Annexes show from this many times the scene's detail threshold: never at the overview of a town (about 1.2-1.6 px/m on
 * a desktop), from mid zoom on. */
export const ANNEX_LOD = 3;
/** Height of a bed above its plot (metres). */
const BED_H = 0.26;

interface Slot { mesh: THREE.InstancedMesh; i: number }
/** Key of one annex of one building: `${building index}:${annex index}`. */
const key = (bi: number, ai: number) => `${bi}:${ai}`;

export class AnnexLayer {
  group = new THREE.Group();
  /** pickable meshes */
  meshes: THREE.InstancedMesh[] = [];
  private owners = new Map<THREE.InstancedMesh, number[]>();
  /** the annex kind of each instance (a garden bed is its garden's) */
  private kinds = new Map<THREE.InstancedMesh, AnnexKind[]>();
  private slots = new Map<string, Slot[]>();
  private tints = new Map<THREE.InstancedMesh, THREE.InstancedBufferAttribute>();
  private material: THREE.MeshLambertMaterial;
  private far = false;
  private paintKey = '';
  /** where each annex's model top is (world), for the change icons */
  tops = new Map<string, { x: number; y: number; z: number }>();

  constructor(private buildings: Building[], theme: Theme) {
    this.material = buildingMaterial(theme.name === 'night');
    const per = new Map<AnnexKind, { bi: number; ai: number; m: THREE.Matrix4 }[]>();
    const beds: { bi: number; ai: number; m: THREE.Matrix4 }[] = [];
    const q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3();
    buildings.forEach((b, bi) => {
      const house = houseRect(b);
      (b.annexes ?? []).forEach((a, ai) => {
        if (a.w <= 0 || a.d <= 0) return;
        const pl = annexPlacement(a, house);
        // the watchtower stays a little taller than a stall, never a landmark
        const k = a.kind === 'tests' ? Math.min(1, 1.15 / Math.max(0.01, pl.sx)) : 1;
        const m = new THREE.Matrix4().compose(p.set(pl.x, 0, pl.z), q.setFromAxisAngle(UP, pl.ry), s.set(pl.sx * k, pl.sy * k, pl.sz * k));
        if (!per.has(a.kind)) per.set(a.kind, []);
        per.get(a.kind)!.push({ bi, ai, m });
        this.tops.set(key(bi, ai), { x: pl.x, y: pl.sy * k * ANNEX_TOP[a.kind], z: pl.z });
        if (a.kind === 'stories') for (const r of gardenBeds(a)) beds.push({ bi, ai, m: new THREE.Matrix4().compose(p.set(r.x + r.w / 2, 0.02, r.z + r.d / 2), q.identity(), s.set(r.w, BED_H, r.d)) });
      });
    });
    const white = new THREE.Color(0xffffff);
    const add = (name: string, geo: THREE.BufferGeometry, list: { bi: number; ai: number; m: THREE.Matrix4 }[]) => {
      const tint = new THREE.InstancedBufferAttribute(new Float32Array(list.length), 1);
      geo.setAttribute('instanceTint', tint);
      const mesh = new THREE.InstancedMesh(geo, this.material, list.length);
      mesh.name = name;
      list.forEach((it, i) => {
        mesh.setMatrixAt(i, it.m);
        mesh.setColorAt(i, white);
        const k = key(it.bi, it.ai);
        if (!this.slots.has(k)) this.slots.set(k, []);
        this.slots.get(k)!.push({ mesh, i });
      });
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingBox();
      mesh.computeBoundingSphere();
      this.owners.set(mesh, list.map((it) => it.bi));
      this.kinds.set(mesh, list.map((it) => (buildings[it.bi].annexes ?? [])[it.ai].kind));
      this.tints.set(mesh, tint);
      this.meshes.push(mesh);
      this.group.add(mesh);
    };
    for (const kind of ANNEX_KINDS) { const list = per.get(kind); if (list?.length) add('annex-' + kind, annexGeometry(kind), list); }
    if (beds.length) add('annex-beds', bedGeometry(), beds);
  }

  /** How many annex models stand (for checks). */
  get count(): number { let n = 0; for (const m of this.meshes) if (m.name !== 'annex-beds') n += m.count; return n; }

  /** Hide the annexes below ANNEX_LOD x LOD_PPM pixels per metre; true when it changed. */
  setDetail(ppm: number): boolean {
    const far = ppm < LOD_PPM * ANNEX_LOD;
    if (far === this.far) return false;
    this.far = far;
    this.group.visible = !far;
    return true;
  }

  /** Building index of an annex hit by a raycast, or -1. */
  ownerOf(hit: THREE.Intersection): number {
    const list = this.owners.get(hit.object as THREE.InstancedMesh);
    return list && hit.instanceId !== undefined ? list[hit.instanceId] : -1;
  }

  /** Building index and annex kind of an annex hit by a raycast, or null. */
  annexAt(hit: THREE.Intersection): { bi: number; kind: AnnexKind } | null {
    const m = hit.object as THREE.InstancedMesh, bis = this.owners.get(m), ks = this.kinds.get(m);
    if (!bis || !ks || hit.instanceId === undefined) return null;
    return { bi: bis[hit.instanceId], kind: ks[hit.instanceId] };
  }

  /** World point above an annex (its model's top), for the change icons; null when the annex is not drawn. */
  topOf(bi: number, kind: AnnexKind): { x: number; y: number; z: number } | null {
    const ai = (this.buildings[bi]?.annexes ?? []).findIndex((a) => a.kind === kind);
    return ai < 0 ? null : this.tops.get(key(bi, ai)) ?? null;
  }

  /**
   * Colour the annexes: one changed by the turn (`accent`, keyed `${bi}:${kind}`) takes the change colour almost
   * fully; the annexes of a building outside the focus are dimmed like it; the rest keep their own colours.
   */
  paint(focus: Set<number> | null, dim: number, accent: Map<string, number>, grey: number): void {
    const k = `${focus ? [...focus].join(',') : '-'}|${dim}|${[...accent].join(',')}`;
    if (k === this.paintKey) return;
    this.paintKey = k;
    const c = new THREE.Color();
    this.buildings.forEach((b, bi) => (b.annexes ?? []).forEach((a, ai) => {
      const acc = accent.get(`${bi}:${a.kind}`);
      let color = 0xffffff, tint = 0;
      if (acc !== undefined) { color = acc; tint = 0.94; }
      else if (focus && !focus.has(bi)) { color = grey; tint = dim; }
      for (const s of this.slots.get(key(bi, ai)) ?? []) { s.mesh.setColorAt(s.i, c.setHex(color)); this.tints.get(s.mesh)!.setX(s.i, tint); }
    }));
    for (const m of this.meshes) { if (m.instanceColor) m.instanceColor.needsUpdate = true; this.tints.get(m)!.needsUpdate = true; }
  }

  /** Triangles drawn by the annex models (for the frame cost report). */
  get triangles(): number {
    let n = 0;
    for (const m of this.meshes) n += (m.geometry.getAttribute('position').count / 3) * m.count;
    return n;
  }

  dispose(): void {
    for (const m of this.meshes) { m.geometry.dispose(); m.dispose(); }
    this.material.dispose();
  }
}
