// Nested estates on the ground, laid out like a planned town: rounded plates in the colour of their district,
// lighter with nesting depth (district, estate, mini estate), with a thin outline, pale lot pads under the buildings, plain paving for the central quarter and
// the outline of the selected estate. Few draw calls: one merged mesh for the plots (vertex colours, tinted per area),
// one for the borders, one instanced mesh for the lots, one for the paving and one for the outline.
import * as THREE from 'three';
import type { Area, Building, Rect } from '../types';
import { zoneTone, type Theme } from './theme';
import { districtZones } from '../logic/zones';
import { ringArea, roundedRect } from '../logic/coast';
import { ribbon, type XZ } from '../logic/polyline';
import { cobbleTexture } from './textures';
import { roadScale } from '../logic/network';
import { flatGeometry, polygonOffset, pushColor } from './flat';
import { setTRS, unitBox } from './geometries';

/** Top of an area's plot above the land; deeper estates sit a little higher (at most TILE_H). */
export function plotTop(depth: number): number { return 0.2 + Math.min(2, Math.max(0, depth)) * 0.05; }

/** Corner radius of an estate's plot: rounder for districts, never more than a third of the short side. */
export function plotRadius(a: Pick<Area, 'depth' | 'rect'>): number {
  return Math.min([5, 3.5, 2.5][Math.min(2, a.depth)], Math.min(a.rect.w, a.rect.d) / 3);
}

export const insetRect = (r: Rect, k: number): Rect => ({ x: r.x + k, z: r.z + k, w: Math.max(0, r.w - 2 * k), d: Math.max(0, r.d - 2 * k) });

/** The rounded outline of an estate's plot (inset by `k` metres). */
export function plotRing(a: Pick<Area, 'depth' | 'rect'>, k = 0): XZ[] {
  return roundedRect(insetRect(a.rect, k), Math.max(0.5, plotRadius(a) - k), 5);
}

/** Width of the outline of an estate at the end of a web, at road scale 1. */
const WEB_LINE = 0.5;

export class AreaLayer {
  group = new THREE.Group();
  plots: THREE.Mesh;
  private outline: THREE.Mesh | null = null;
  private outlineMat: THREE.MeshBasicMaterial;
  private keep: { dispose(): void }[] = [];
  private base: number[] = [];
  private order: Area[] = [];
  /** first vertex and vertex count of every area's plot */
  private ranges: [number, number][] = [];
  private tintKey = '';

  constructor(private areas: Area[], buildings: Building[], theme: Theme) {
    // deepest last so a raycast meets the innermost plot first (it is also the highest)
    const order = [...areas].sort((a, b) => a.depth - b.depth);
    this.order = order;
    const zone = districtZones(areas);
    const pos: number[] = [], nrm: number[] = [];
    for (const a of order) {
      const start = pos.length / 3;
      // clockwise in (x, z) so the side faces (p, q, up) look outwards
      const ring = ringArea(plotRing(a)) > 0 ? plotRing(a).reverse() : plotRing(a), y = plotTop(a.depth), y0 = a.depth ? plotTop(a.depth - 1) : -0.05;
      const cx = a.rect.x + a.rect.w / 2, cz = a.rect.z + a.rect.d / 2;
      for (let i = 0; i < ring.length; i++) {
        const p = ring[i], q = ring[(i + 1) % ring.length];
        // top (a fan from the centre: the ring is convex), then the low side
        pos.push(cx, y, cz, q[0], y, q[1], p[0], y, p[1]);
        nrm.push(0, 1, 0, 0, 1, 0, 0, 1, 0);
        const dx = q[0] - p[0], dz = q[1] - p[1], l = Math.hypot(dx, dz) || 1, nx = -dz / l, nz = dx / l;
        pos.push(p[0], y0, p[1], q[0], y0, q[1], q[0], y, q[1], p[0], y0, p[1], q[0], y, q[1], p[0], y, p[1]);
        for (let k = 0; k < 6; k++) nrm.push(nx, 0, nz);
      }
      this.ranges.push([start, pos.length / 3 - start]);
      this.base.push(a.central ? theme.paved[a.depth % 2] : zoneTone(theme, zone.get(a.id) ?? null, a.depth));
    }
    fixWinding(pos, nrm);
    const g = this.k(new THREE.BufferGeometry());
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(pos.length), 3));
    g.computeBoundingSphere();
    this.plots = new THREE.Mesh(g, this.k(new THREE.MeshLambertMaterial({ vertexColors: true })));
    this.plots.name = 'area-plots';
    this.paint(this.base);
    this.group.add(this.plots, this.borders(order, theme), this.lots(order, buildings, theme), this.paving(order.filter((a) => a.central), theme));
    this.webMat = this.k(new THREE.MeshBasicMaterial({ vertexColors: true, fog: false, transparent: true, depthWrite: false, side: THREE.DoubleSide, ...polygonOffset(-4) }));
    this.outlineMat = this.k(new THREE.MeshBasicMaterial({ color: 0xffd21f, transparent: true, opacity: 0.95, depthTest: false, side: THREE.DoubleSide }));
  }

  private k<T extends { dispose(): void }>(x: T): T { this.keep.push(x); return x; }

  private paint(cols: number[]): void {
    const attr = this.plots.geometry.getAttribute('color') as THREE.BufferAttribute;
    const c = new THREE.Color();
    cols.forEach((hex, i) => {
      c.setHex(hex);
      const [start, n] = this.ranges[i];
      for (let v = start; v < start + n; v++) attr.setXYZ(v, c.r, c.g, c.b);
    });
    attr.needsUpdate = true;
  }

  /** Thin outlines just inside every plot: a darker one round districts, a lighter one round estates. */
  private borders(order: Area[], theme: Theme): THREE.Mesh {
    const pos: number[] = [], nrm: number[] = [], col: number[] = [];
    const c = new THREE.Color();
    for (const a of order) {
      const ring = plotRing(a, a.depth === 0 ? 0.55 : 0.35), y = plotTop(a.depth) + 0.015;
      c.setHex(a.central ? theme.kerb : a.depth === 0 ? theme.hedge : theme.border);
      for (const [x, z] of ribbon([...ring, ring[0], ring[1]], a.depth === 0 ? 0.5 : 0.26)) { pos.push(x, y, z); nrm.push(0, 1, 0); col.push(c.r, c.g, c.b); }
    }
    fixWinding(pos, null, undefined, col);
    const g = this.k(new THREE.BufferGeometry());
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.computeBoundingSphere();
    const m = new THREE.Mesh(g, this.k(new THREE.MeshLambertMaterial({ vertexColors: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })));
    m.name = 'area-borders';
    m.raycast = () => {};
    return m;
  }

  /** A pale pad under every building, so the lots of an estate read as a planned row. */
  private lots(order: Area[], buildings: Building[], theme: Theme): THREE.InstancedMesh {
    const depth = new Map(order.map((a) => [a.id, a.depth]));
    const m = new THREE.InstancedMesh(this.k(unitBox()), this.k(new THREE.MeshLambertMaterial({ color: theme.lot })), Math.max(1, buildings.length));
    buildings.forEach((b, i) => {
      const y = plotTop(depth.get(b.areaId) ?? 0);
      setTRS(m, i, b.x + b.w / 2, y - 0.02, b.z + b.d / 2, b.w + 1.8, 0.05, b.d + 1.8);
    });
    m.count = buildings.length;
    m.instanceMatrix.needsUpdate = true;
    m.computeBoundingSphere();
    m.raycast = () => {};
    m.name = 'lots';
    return this.k(m);
  }

  /** Cobbles over the central plots, one merged mesh with world-space UVs (one tile = 4 m). */
  private paving(list: Area[], theme: Theme): THREE.Object3D {
    if (!list.length) return new THREE.Group();
    const pos: number[] = [], uv: number[] = [];
    for (const a of list) {
      const ring = plotRing(a, a.depth === 0 ? 1.2 : 0.8), y = plotTop(a.depth) + 0.012;
      const cx = a.rect.x + a.rect.w / 2, cz = a.rect.z + a.rect.d / 2;
      for (let i = 0; i < ring.length; i++) {
        const p = ring[i], q = ring[(i + 1) % ring.length];
        pos.push(cx, y, cz, q[0], y, q[1], p[0], y, p[1]);
        uv.push(cx / 4, cz / 4, q[0] / 4, q[1] / 4, p[0] / 4, p[1] / 4);
      }
    }
    fixWinding(pos, null, uv);
    const g = this.k(new THREE.BufferGeometry());
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.computeVertexNormals();
    const tex = this.k(cobbleTexture(theme.paved[0], theme.paved[1]));
    const m = new THREE.Mesh(g, this.k(new THREE.MeshLambertMaterial({ map: tex, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 })));
    m.name = 'paving';
    m.raycast = () => {};
    return m;
  }

  /** Tint the plots (owner's view lenses): per area a colour and how much of it replaces the plot colour; null resets. */
  tint(of: ((a: Area) => { color: number; mix: number } | null) | null): void {
    const c = new THREE.Color(), t = new THREE.Color();
    const cols = this.order.map((a, i) => {
      const x = of?.(a);
      return x && x.mix > 0 ? c.setHex(this.base[i]).lerp(t.setHex(x.color), x.mix).getHex() : this.base[i];
    });
    const key = cols.join(',');
    if (key === this.tintKey) return;
    this.tintKey = key;
    this.paint(cols);
  }

  /** Area hit by a raycast on the plots, or null. */
  areaOf(hit: THREE.Intersection): string | null {
    if (hit.object !== this.plots || hit.faceIndex == null) return null;
    const v = hit.faceIndex * 3;
    let lo = 0, hi = this.ranges.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (this.ranges[mid][0] <= v) lo = mid; else hi = mid - 1; }
    return this.order[lo]?.id ?? null;
  }

  /** Outline of the selected estate (null clears it). */
  select(areaId: string | null): void {
    if (this.outline) { this.group.remove(this.outline); this.outline.geometry.dispose(); this.outline = null; }
    const a = areaId ? this.areas.find((x) => x.id === areaId) : null;
    if (!a) return;
    const ring = plotRing(a, 0.1);
    this.outline = new THREE.Mesh(flatGeometry(ribbon([...ring, ring[0], ring[1]], 0.55), plotTop(a.depth) + 0.9), this.outlineMat);
    this.outline.renderOrder = 6;
    this.outline.raycast = () => {};
    this.group.add(this.outline);
  }

  private webMesh: THREE.Mesh | null = null;
  private webMat: THREE.MeshBasicMaterial;
  private webEnds: { id: string; color: number }[] = [];
  private webKey = '';
  private scale = 1;

  /** The estates at the ends of the selected estate's web (docs/contract.md, "Streets on demand"): a thin outline in the colour of its roads. */
  web(ends: { id: string; color: number }[]): void {
    const key = ends.map((e) => e.id + e.color).join('|') + '#' + this.scale;
    if (key === this.webKey) return;
    this.webKey = key;
    this.webEnds = ends;
    if (this.webMesh) { this.group.remove(this.webMesh); this.webMesh.geometry.dispose(); this.webMesh = null; }
    const tris: XZ[] = [], rgba: number[] = [];
    for (const e of ends) {
      const a = this.areas.find((x) => x.id === e.id);
      if (!a) continue;
      const ring = plotRing(a, 0.1), t = ribbon([...ring, ring[0], ring[1]], WEB_LINE * this.scale);
      tris.push(...t);
      pushColor(rgba, e.color, 0.9, t.length);
    }
    if (!tris.length) return;
    this.webMesh = new THREE.Mesh(flatGeometry(tris, plotTop(2) + 0.12, rgba), this.webMat);
    this.webMesh.renderOrder = 5;
    this.webMesh.name = 'web-ends';
    this.webMesh.raycast = () => {};
    this.group.add(this.webMesh);
  }

  /** From far away the outlines widen with the roads; true when they were built again. */
  setDetail(ppm: number): boolean {
    const scale = roadScale(ppm);
    if (scale === this.scale) return false;
    this.scale = scale;
    this.web(this.webEnds);
    return this.webEnds.length > 0;
  }

  dispose(): void {
    this.select(null);
    this.web([]);
    for (const d of this.keep) d.dispose();
  }
}

/** Make every horizontal triangle face up (swapping two vertices, with their normals or uvs). */
function fixWinding(pos: number[], nrm: number[] | null, uv?: number[], col?: number[]): void {
  for (let t = 0; t + 8 < pos.length; t += 9) {
    if (pos[t + 1] !== pos[t + 4] || pos[t + 1] !== pos[t + 7]) continue;
    const ax = pos[t], az = pos[t + 2], bx = pos[t + 3], bz = pos[t + 5], cx = pos[t + 6], cz = pos[t + 8];
    if ((bz - az) * (cx - ax) - (bx - ax) * (cz - az) >= 0) continue;
    for (const k of [0, 1, 2]) { const v = pos[t + 3 + k]; pos[t + 3 + k] = pos[t + 6 + k]; pos[t + 6 + k] = v; }
    for (const arr of [nrm, col]) if (arr) for (const k of [0, 1, 2]) { const v = arr[t + 3 + k]; arr[t + 3 + k] = arr[t + 6 + k]; arr[t + 6 + k] = v; }
    if (uv) { const u = (t / 9) * 6; for (const k of [0, 1]) { const v = uv[u + 2 + k]; uv[u + 2 + k] = uv[u + 4 + k]; uv[u + 4 + k] = v; } }
  }
}
