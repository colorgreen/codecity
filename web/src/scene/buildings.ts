// Buildings as instanced low-poly shapes, one InstancedMesh per part shape (about 8 draw calls in total).
import * as THREE from 'three';
import type { Building } from '../types';
import type { Theme } from './theme';
import { setTRS, unitBox, unitCone, unitCylinder, unitPrism, unitPyramid } from './geometries';

type PartKey = 'body' | 'cylBody' | 'slab' | 'prism' | 'cone' | 'pyr' | 'pole' | 'flag';
interface Part { key: PartKey; x: number; y: number; z: number; sx: number; sy: number; sz: number; rot?: number }

/** Parts of one building, in world coordinates. */
export function partsOf(b: Building): Part[] {
  const cx = b.x + b.w / 2, cz = b.z + b.d / 2, h = Math.max(1, b.h);
  const ridgeRot = b.w >= b.d ? 0 : Math.PI / 2;
  const L = Math.max(b.w, b.d), S = Math.min(b.w, b.d);
  switch (b.kind) {
    case 'workshop': return [
      { key: 'body', x: cx, y: 0, z: cz, sx: b.w, sy: h * 0.68, sz: b.d },
      { key: 'prism', x: cx, y: h * 0.68, z: cz, sx: L * 1.04, sy: h * 0.32 + 0.4, sz: S * 1.08, rot: ridgeRot }];
    case 'gatehouse': return [
      { key: 'body', x: cx, y: 0, z: cz, sx: b.w, sy: h, sz: b.d },
      { key: 'slab', x: cx, y: h, z: cz, sx: b.w * 1.08, sy: 0.5, sz: b.d * 1.08 },
      { key: 'pole', x: b.x + b.w * 0.25, y: h + 0.5, z: b.z + b.d * 0.25, sx: 0.18, sy: 3.4, sz: 0.18 },
      { key: 'flag', x: b.x + b.w * 0.25 + 0.75, y: h + 2.9, z: b.z + b.d * 0.25, sx: 1.5, sy: 0.9, sz: 0.06 }];
    case 'granary': return [
      { key: 'cylBody', x: cx, y: 0, z: cz, sx: S, sy: h * 0.65, sz: S },
      { key: 'cone', x: cx, y: h * 0.65, z: cz, sx: S * 1.15, sy: h * 0.35 + 1.2, sz: S * 1.15 }];
    case 'stall': return [
      { key: 'body', x: cx, y: 0, z: cz, sx: b.w * 0.86, sy: h, sz: b.d * 0.86 },
      { key: 'slab', x: cx, y: h, z: cz, sx: b.w * 1.06, sy: 0.35, sz: b.d * 1.06 }];
    case 'tower': return [
      { key: 'body', x: cx, y: 0, z: cz, sx: S * 0.62, sy: h * 0.86, sz: S * 0.62 },
      { key: 'pyr', x: cx, y: h * 0.86, z: cz, sx: S * 0.8, sy: h * 0.14 + 1.6, sz: S * 0.8 }];
    case 'hall': return [
      { key: 'body', x: cx, y: 0, z: cz, sx: b.w, sy: h * 0.55, sz: b.d },
      { key: 'prism', x: cx, y: h * 0.55, z: cz, sx: L * 1.03, sy: h * 0.22 + 0.5, sz: S * 1.06, rot: ridgeRot },
      { key: 'pyr', x: cx, y: h * 0.55, z: cz, sx: S * 0.22, sy: h * 0.45 + 4, sz: S * 0.22 }];
    default: return [{ key: 'body', x: cx, y: 0, z: cz, sx: b.w, sy: h, sz: b.d }];
  }
}

const BODY_KEYS: PartKey[] = ['body', 'cylBody'];

export class BuildingLayer {
  group = new THREE.Group();
  meshes: THREE.InstancedMesh[] = [];
  /** for each mesh: instance index -> building index */
  private owners = new Map<THREE.InstancedMesh, number[]>();
  private bodyIdx = new Map<THREE.InstancedMesh, number[]>();
  private bodyColors: number[] = [];
  private fixedColor = new Map<THREE.InstancedMesh, number>();

  constructor(private buildings: Building[], private theme: Theme) {
    const byKey = new Map<PartKey, { b: number; p: Part }[]>();
    buildings.forEach((b, bi) => {
      for (const p of partsOf(b)) {
        if (!byKey.has(p.key)) byKey.set(p.key, []);
        byKey.get(p.key)!.push({ b: bi, p });
      }
    });
    const geo: Record<PartKey, THREE.BufferGeometry> = {
      body: unitBox(), cylBody: unitCylinder(), slab: unitBox(), prism: unitPrism(), cone: unitCone(),
      pyr: unitPyramid(), pole: unitBox(), flag: unitBox(),
    };
    const emissive = theme.name === 'night' ? 0x2a2620 : 0x000000;
    for (const [key, list] of byKey) {
      const mat = new THREE.MeshLambertMaterial({ color: 0xffffff, emissive });
      const mesh = new THREE.InstancedMesh(geo[key], mat, list.length);
      mesh.name = 'building-' + key;
      list.forEach(({ p }, i) => setTRS(mesh, i, p.x, p.y, p.z, p.sx, p.sy, p.sz, p.rot ?? 0));
      const fixed = key === 'flag' ? 0xc0392b : key === 'pole' ? 0x5a4a3a : key === 'cone' ? 0xb0763a
        : key === 'pyr' ? theme.roofTower : theme.roof;
      list.forEach((_, i) => mesh.setColorAt(i, new THREE.Color(fixed)));
      this.fixedColor.set(mesh, fixed);
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
      mesh.computeBoundingBox();
      this.owners.set(mesh, list.map((x) => x.b));
      if (BODY_KEYS.includes(key)) this.bodyIdx.set(mesh, list.map((x) => x.b));
      this.meshes.push(mesh);
      this.group.add(mesh);
    }
  }

  /** Index of the building hit by a raycast intersection, or -1. */
  ownerOf(hit: THREE.Intersection): number {
    const list = this.owners.get(hit.object as THREE.InstancedMesh);
    return list && hit.instanceId !== undefined ? list[hit.instanceId] : -1;
  }

  /**
   * Paint bodies with the lens colour; when a focus set is given the rest is dimmed.
   * `accent` maps building index to an override colour (selection, readers, writers).
   */
  paint(colorOf: (b: Building) => number, focus: Set<number> | null, accent: Map<number, number>): void {
    const grey = new THREE.Color(this.theme.name === 'night' ? 0x3a3a3a : 0xbdbdbd);
    const c = new THREE.Color();
    this.bodyColors = this.buildings.map(colorOf);
    for (const [mesh, idx] of this.bodyIdx) {
      idx.forEach((bi, i) => {
        c.setHex(accent.get(bi) ?? this.bodyColors[bi]);
        if (focus && !focus.has(bi) && !accent.has(bi)) c.lerp(grey, 0.7);
        mesh.setColorAt(i, c);
      });
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
    // roofs, flags and spires follow the dimming too
    for (const [mesh, idx] of this.owners) {
      if (this.bodyIdx.has(mesh)) continue;
      const base = this.fixedColor.get(mesh) ?? 0xffffff;
      idx.forEach((bi, i) => {
        c.setHex(base);
        if (focus && !focus.has(bi) && !accent.has(bi)) c.lerp(grey, 0.7);
        mesh.setColorAt(i, c);
      });
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }

  dispose(): void {
    for (const m of this.meshes) { m.geometry.dispose(); (m.material as THREE.Material).dispose(); m.dispose(); }
  }
}
