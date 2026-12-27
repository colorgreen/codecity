// Gate banners: every gate name on two faces of its toll house's lintel, merged into one mesh per texture atlas. A name only reads
// when its banner is wide enough on screen; smaller (or far away) gates show a plain little pennant instead, and the
// selected gate always shows its name. The switch rewrites the quads of the gates whose mode changed.
import * as THREE from 'three';
import type { Gate } from '../types';
import { bannerShown } from '../logic/banners';
import { ATLAS_COLS, ATLAS_ROWS, bannerAtlas } from './textures';

/** one atlas cell is the plain pennant */
const PER_ATLAS = ATLAS_COLS * ATLAS_ROWS - 1;
const BANNER_H = 2.4;
const FLAG_W = 2.2, FLAG_H = 1.5;

interface Chunk { mesh: THREE.Mesh; gates: Gate[]; rows: number; shown: boolean[] }

/** Unit vector along the road through a gate, towards its bridge (the contract's angle: radians from +X towards +Z). */
export function gateNormal(g: Pick<Gate, 'angle'>): [number, number] { return [Math.cos(g.angle), Math.sin(g.angle)]; }

export function bannerWidth(g: Pick<Gate, 'width'>): number { return Math.max(g.width + 2, 7); }

export class BannerSet {
  meshes: THREE.Mesh[] = [];
  private chunks: Chunk[] = [];
  private v = new THREE.Vector3();

  constructor(gates: Gate[], night: boolean, private y: number) {
    for (let start = 0; start < gates.length; start += PER_ATLAS) {
      const chunk = gates.slice(start, start + PER_ATLAS);
      const rows = Math.max(1, Math.ceil((chunk.length + 1) / ATLAS_COLS));
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(chunk.length * 8 * 3), 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(chunk.length * 8 * 2), 2));
      const idx: number[] = [];
      for (let i = 0; i < chunk.length * 2; i++) { const b = i * 4; idx.push(b, b + 1, b + 2, b, b + 2, b + 3); }
      geo.setIndex(idx);
      const mat = new THREE.MeshBasicMaterial({ map: bannerAtlas(chunk.map((g) => g.name), night, true), transparent: true, alphaTest: 0.1 });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = 'banners';
      mesh.userData.gateIds = chunk.map((g) => g.id);
      const c: Chunk = { mesh, gates: chunk, rows, shown: chunk.map(() => false) };
      chunk.forEach((_, i) => this.write(c, i, false));
      geo.computeBoundingSphere();
      this.chunks.push(c);
      this.meshes.push(mesh);
    }
  }

  /** Quads of one gate: the named banner on both faces, or the plain pennant. */
  private write(c: Chunk, i: number, banner: boolean): void {
    const g = c.gates[i], y = this.y;
    const pos = c.mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const uv = c.mesh.geometry.getAttribute('uv') as THREE.BufferAttribute;
    const [nx, nz] = gateNormal(g);
    const ax = -nz, az = nx;
    const cell = banner ? i : c.gates.length;
    const u0 = (cell % ATLAS_COLS) / ATLAS_COLS, u1 = u0 + 1 / ATLAS_COLS;
    const v1 = 1 - Math.floor(cell / ATLAS_COLS) / c.rows, v0 = v1 - 1 / c.rows;
    const w = banner ? bannerWidth(g) : FLAG_W, h = banner ? BANNER_H : FLAG_H;
    const yc = banner ? y : y + 0.2;
    [1, -1].forEach((sign, k) => {
      const cx = g.x + nx * 1.4 * sign, cz = g.z + nz * 1.4 * sign;
      // seen from outside along -normal*sign, the text must read left to right
      const sx = -ax * sign * (w / 2), sz = -az * sign * (w / 2);
      const b = (i * 2 + k) * 4;
      pos.setXYZ(b, cx - sx, yc - h / 2, cz - sz); pos.setXYZ(b + 1, cx + sx, yc - h / 2, cz + sz);
      pos.setXYZ(b + 2, cx + sx, yc + h / 2, cz + sz); pos.setXYZ(b + 3, cx - sx, yc + h / 2, cz - sz);
      uv.setXY(b, u0, v0); uv.setXY(b + 1, u1, v0); uv.setXY(b + 2, u1, v1); uv.setXY(b + 3, u0, v1);
    });
    pos.needsUpdate = true;
    uv.needsUpdate = true;
    c.shown[i] = banner;
  }

  /**
   * Switch each gate between its named banner and the pennant for the current camera: the banner when it would be at
   * least ~60 px wide on screen, or when the gate is in `focus`. True when anything changed.
   */
  update(camera: THREE.PerspectiveCamera, viewportH: number, focus: ReadonlySet<string>): boolean {
    const k = viewportH / (2 * Math.tan((camera.fov * Math.PI) / 360));
    let changed = false;
    for (const c of this.chunks) {
      c.gates.forEach((g, i) => {
        const d = this.v.set(g.x, this.y, g.z).distanceTo(camera.position);
        const px = (bannerWidth(g) * k) / Math.max(1, d);
        const want = bannerShown(px, focus.has(g.id), c.shown[i]);
        if (want !== c.shown[i]) { this.write(c, i, want); changed = true; }
      });
    }
    return changed;
  }

  /** Gate id of a banner hit (two faces of two triangles per gate). */
  gateOf(hit: THREE.Intersection): string | null {
    const ids = hit.object.userData.gateIds as string[] | undefined;
    if (!ids || hit.faceIndex == null || hit.object.name !== 'banners') return null;
    return ids[Math.floor(hit.faceIndex / 4)] ?? null;
  }

  dispose(): void {
    for (const m of this.meshes) {
      m.geometry.dispose();
      const mat = m.material as THREE.MeshBasicMaterial;
      mat.map?.dispose();
      mat.dispose();
    }
  }
}
