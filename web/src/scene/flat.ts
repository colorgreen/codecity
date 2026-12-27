// Flat ground geometry: triangles on a horizontal plane (roads, flow bands, streets, outlines), optionally with
// per-vertex RGBA colours.
import * as THREE from 'three';
import type { XZ } from '../logic/polyline';

/** Flat triangles at height y; `rgba` holds 4 floats per vertex (or is omitted). Normals point up. */
export function flatGeometry(tris: XZ[], y: number, rgba?: number[]): THREE.BufferGeometry {
  const pos = new Float32Array(tris.length * 3), nrm = new Float32Array(tris.length * 3);
  tris.forEach(([x, z], i) => { pos[i * 3] = x; pos[i * 3 + 1] = y; pos[i * 3 + 2] = z; nrm[i * 3 + 1] = 1; });
  // every triangle faces up: a double-sided lit material would darken a back face (it flips the normal down)
  for (let t = 0; t + 2 < tris.length; t += 3) {
    const [ax, az] = tris[t], [bx, bz] = tris[t + 1], [cx, cz] = tris[t + 2];
    if ((bz - az) * (cx - ax) - (bx - ax) * (cz - az) >= 0) continue;
    for (const k of [0, 2]) { const tmpv = pos[(t + 1) * 3 + k]; pos[(t + 1) * 3 + k] = pos[(t + 2) * 3 + k]; pos[(t + 2) * 3 + k] = tmpv; }
    if (rgba) for (let k = 0; k < 4; k++) { const tmpc = rgba[(t + 1) * 4 + k]; rgba[(t + 1) * 4 + k] = rgba[(t + 2) * 4 + k]; rgba[(t + 2) * 4 + k] = tmpc; }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  if (rgba) g.setAttribute('color', new THREE.Float32BufferAttribute(rgba, 4));
  g.computeBoundingSphere();
  return g;
}

const tmp = new THREE.Color();
/** Push RGBA of an sRGB hex colour `n` times (converted to the working colour space, as materials do). */
export function pushColor(out: number[], hex: number, alpha: number, n: number): void {
  tmp.setHex(hex);
  for (let i = 0; i < n; i++) out.push(tmp.r, tmp.g, tmp.b, alpha);
}

export const polygonOffset = (f: number) => ({ polygonOffset: true, polygonOffsetFactor: f, polygonOffsetUnits: f });
