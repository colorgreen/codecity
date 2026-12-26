// Gate banners: every gate name on two faces of its lintel, merged into one mesh per texture atlas.
import * as THREE from 'three';
import type { Gate } from '../types';
import { outward } from '../logic/walls';
import { ATLAS_COLS, ATLAS_ROWS, bannerAtlas } from './textures';

const PER_ATLAS = ATLAS_COLS * ATLAS_ROWS;

export function buildBanners(gates: Gate[], night: boolean, y: number): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  for (let start = 0; start < gates.length; start += PER_ATLAS) {
    const chunk = gates.slice(start, start + PER_ATLAS);
    const rows = Math.max(1, Math.ceil(chunk.length / ATLAS_COLS));
    const pos: number[] = [], uv: number[] = [], idx: number[] = [];
    chunk.forEach((g, i) => {
      const [nx, nz] = outward(g.side);
      const w = Math.max(g.width + 2, 7), h = 2.4;
      // along the wall: perpendicular to the outward normal
      const ax = -nz, az = nx;
      const u0 = (i % ATLAS_COLS) / ATLAS_COLS, u1 = u0 + 1 / ATLAS_COLS;
      const v1 = 1 - Math.floor(i / ATLAS_COLS) / rows, v0 = v1 - 1 / rows;
      for (const sign of [1, -1]) {
        const cx = g.x + nx * 1.4 * sign, cz = g.z + nz * 1.4 * sign;
        // seen from outside along -normal*sign, the text must read left to right
        const sx = -ax * sign * (w / 2), sz = -az * sign * (w / 2);
        const base = pos.length / 3;
        pos.push(cx - sx, y - h / 2, cz - sz, cx + sx, y - h / 2, cz + sz, cx + sx, y + h / 2, cz + sz, cx - sx, y + h / 2, cz - sz);
        uv.push(u0, v0, u1, v0, u1, v1, u0, v1);
        idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
      }
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx);
    geo.computeBoundingSphere();
    const mat = new THREE.MeshBasicMaterial({ map: bannerAtlas(chunk.map((g) => g.name), night), transparent: true, alphaTest: 0.1 });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'banners';
    mesh.userData.gateIds = chunk.map((g) => g.id);
    out.push(mesh);
  }
  return out;
}

/** Gate id of a banner hit (two faces of two triangles per gate). */
export function bannerGate(hit: THREE.Intersection): string | null {
  const ids = hit.object.userData.gateIds as string[] | undefined;
  if (!ids || hit.faceIndex == null) return null;
  return ids[Math.floor(hit.faceIndex / 4)] ?? null;
}

export function disposeBanner(m: THREE.Mesh): void {
  m.geometry.dispose();
  const mat = m.material as THREE.MeshBasicMaterial;
  mat.map?.dispose();
  mat.dispose();
}
