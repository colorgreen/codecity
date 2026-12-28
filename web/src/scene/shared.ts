// Shared buildings: a stone plinth (a small plaza) under each and a banner on a pole with the number of estates that
// use it. Three draw calls in total: instanced plinths, instanced poles, one merged mesh of badges.
import * as THREE from 'three';
import type { Building } from '../types';
import type { Theme } from './theme';
import { setTRS, unitBox } from './geometries';
import { BADGE_COLS, badgeAtlas } from './textures';
import { TILE_H } from './levels';
import { houseRect, modelTop } from '../logic/kinds';
import { isStrongShared, shareCount } from '../logic/shared';

export const PLINTH_H = TILE_H + 0.14;

export function badgeLabel(n: number): string { return n > 9 ? '9+' : String(n); }

export class SharedLayer {
  group = new THREE.Group();
  private keep: { dispose(): void }[] = [];

  constructor(buildings: Building[], theme: Theme) {
    const list = buildings.filter(isStrongShared);
    if (!list.length) return;
    const box = this.k(unitBox());
    const plinths = this.k(new THREE.InstancedMesh(box, this.k(new THREE.MeshLambertMaterial({ color: theme.plinth })), list.length));
    const poles = this.k(new THREE.InstancedMesh(box, this.k(new THREE.MeshLambertMaterial({ color: 0x4a3b2c })), list.length));
    const labels = [...new Set(list.map((b) => badgeLabel(shareCount(b))))].sort();
    const rows = Math.max(1, Math.ceil(labels.length / BADGE_COLS));
    const pos: number[] = [], uv: number[] = [], idx: number[] = [];
    list.forEach((b, i) => {
      // a homestead: the plinth under its house only (the garden and the yards stay on the ground)
      const r = houseRect(b), pad = b.annexes?.length ? 0.5 : 1.7;
      setTRS(plinths, i, r.x + r.w / 2, 0, r.z + r.d / 2, r.w + pad, PLINTH_H, r.d + pad);
      const px = r.x + r.w + (b.annexes?.length ? 0.1 : 0.35), pz = r.z + r.d + (b.annexes?.length ? 0.1 : 0.35), top = TILE_H + modelTop(b) + 1.8;
      setTRS(poles, i, px, 0, pz, 0.14, top, 0.14);
      const li = labels.indexOf(badgeLabel(shareCount(b)));
      const u0 = (li % BADGE_COLS) / BADGE_COLS, u1 = u0 + 1 / BADGE_COLS;
      const v1 = 1 - Math.floor(li / BADGE_COLS) / rows, v0 = v1 - 1 / rows;
      const s = 0.85, cx = px + s + 0.07, y0 = top - s * 2, y1 = top;
      for (const [dz, flip] of [[0.02, false], [-0.02, true]] as [number, boolean][]) {
        const base = pos.length / 3, xa = flip ? cx + s : cx - s, xb = flip ? cx - s : cx + s;
        pos.push(xa, y0, pz + dz, xb, y0, pz + dz, xb, y1, pz + dz, xa, y1, pz + dz);
        uv.push(u0, v0, u1, v0, u1, v1, u0, v1);
        idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
      }
    });
    const geo = this.k(new THREE.BufferGeometry());
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx);
    geo.computeBoundingSphere();
    const tex = this.k(badgeAtlas(labels, theme.name === 'night'));
    const badges = new THREE.Mesh(geo, this.k(new THREE.MeshBasicMaterial({ map: tex, transparent: true, alphaTest: 0.1, side: THREE.FrontSide })));
    badges.name = 'share-badges';
    for (const m of [plinths, poles]) { m.instanceMatrix.needsUpdate = true; m.computeBoundingSphere(); m.raycast = () => {}; }
    badges.raycast = () => {};
    plinths.name = 'plinths';
    this.group.add(plinths, poles, badges);
  }

  private k<T extends { dispose(): void }>(x: T): T { this.keep.push(x); return x; }

  dispose(): void { for (const d of this.keep) d.dispose(); }
}
