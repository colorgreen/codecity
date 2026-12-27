// Nested estates on the ground: plots shaded by nesting depth (district, estate, mini estate), cobbled paving for the
// central quarter, hedges around districts and low fences around estates with openings where roads enter, and the
// outline of the selected estate. Few draw calls: one instanced mesh each for plots, hedges and fences, one merged
// mesh for the paving, one for the outline.
import * as THREE from 'three';
import type { Area } from '../types';
import type { Theme } from './theme';
import { setTRS, unitBox } from './geometries';
import { borderOpenings, insetRect, wallSegments } from '../logic/walls';
import { cobbleTexture } from './textures';
import { flatGeometry, ribbonTris } from './flat';

/** Top of an area's plot above the city floor; deeper estates sit a little higher (at most TILE_H). */
export function plotTop(depth: number): number { return 0.2 + Math.min(2, Math.max(0, depth)) * 0.05; }

export class AreaLayer {
  group = new THREE.Group();
  plots: THREE.InstancedMesh;
  private outline: THREE.Mesh | null = null;
  private outlineMat: THREE.MeshBasicMaterial;
  private keep: { dispose(): void }[] = [];
  private base: number[] = [];
  private order: Area[] = [];
  private tintKey = '';

  /** `lines`: road segments (and routes of an older server) that open the borders; `middle` adds an opening mid-side. */
  constructor(private areas: Area[], theme: Theme, lines: [number, number][][], middle = false) {
    const box = this.k(unitBox());
    const lambert = (o: THREE.MeshLambertMaterialParameters) => this.k(new THREE.MeshLambertMaterial(o));
    // deepest last so a raycast meets the innermost plot first (it is also the highest)
    const order = [...areas].sort((a, b) => a.depth - b.depth);
    this.plots = new THREE.InstancedMesh(box, lambert({ color: 0xffffff }), Math.max(1, order.length));
    this.plots.name = 'area-plots';
    const c = new THREE.Color();
    order.forEach((a, i) => {
      const r = a.rect;
      setTRS(this.plots, i, r.x + r.w / 2, 0, r.z + r.d / 2, r.w, plotTop(a.depth), r.d);
      const base = a.central ? theme.paved[a.depth % 2] : theme.plots[Math.min(2, a.depth)];
      this.base.push(base);
      this.plots.setColorAt(i, c.setHex(base));
    });
    this.order = order;
    this.plots.count = order.length;
    this.plots.userData.areaIds = order.map((a) => a.id);
    this.group.add(this.plots);
    this.group.add(this.paving(order.filter((a) => a.central), theme));
    // borders
    const hedges: { s: ReturnType<typeof wallSegments>[number]; color: number }[] = [];
    const fences: ReturnType<typeof wallSegments> = [];
    for (const a of order) {
      const inner = insetRect(a.rect, a.depth === 0 ? 0.45 : 0.35);
      const near = lines.filter((l) => l.some(([x, z]) => x >= inner.x - 1 && x <= inner.x + inner.w + 1 && z >= inner.z - 1 && z <= inner.z + inner.d + 1)
        || l.length === 2 && crossesRect(l, inner));
      const segs = wallSegments(inner, borderOpenings(inner, near, 2.6, middle ? 3 : 0), 0.4);
      if (a.depth === 0) for (const s of segs) hedges.push({ s, color: a.central ? theme.kerb : theme.hedge });
      else fences.push(...segs);
    }
    const hedge = new THREE.InstancedMesh(box, lambert({ color: 0xffffff }), Math.max(1, hedges.length));
    hedges.forEach(({ s, color }, i) => {
      const len = Math.hypot(s.x2 - s.x1, s.z2 - s.z1), rot = Math.atan2(s.z2 - s.z1, s.x2 - s.x1);
      setTRS(hedge, i, (s.x1 + s.x2) / 2, 0, (s.z1 + s.z2) / 2, len, 1.0, 0.75, -rot);
      hedge.setColorAt(i, c.setHex(color));
    });
    hedge.count = hedges.length;
    const fence = new THREE.InstancedMesh(box, lambert({ color: theme.fence }), Math.max(1, fences.length));
    fences.forEach((s, i) => {
      const len = Math.hypot(s.x2 - s.x1, s.z2 - s.z1), rot = Math.atan2(s.z2 - s.z1, s.x2 - s.x1);
      setTRS(fence, i, (s.x1 + s.x2) / 2, 0, (s.z1 + s.z2) / 2, len, 0.75, 0.16, -rot);
    });
    fence.count = fences.length;
    hedge.name = 'hedges';
    fence.name = 'fences';
    this.group.add(hedge, fence);
    for (const m of [this.plots, hedge, fence]) {
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
      m.computeBoundingSphere();
      this.k(m);
    }
    this.outlineMat = this.k(new THREE.MeshBasicMaterial({ color: 0xffd21f, transparent: true, opacity: 0.95, depthTest: false, side: THREE.DoubleSide }));
  }

  private k<T extends { dispose(): void }>(x: T): T { this.keep.push(x); return x; }

  /** Cobbles over the central plots, one merged mesh with world-space UVs (one tile = 4 m). */
  private paving(list: Area[], theme: Theme): THREE.Object3D {
    if (!list.length) return new THREE.Group();
    const pos: number[] = [], uv: number[] = [];
    for (const a of list) {
      const r = insetRect(a.rect, a.depth === 0 ? 1.2 : 0.8), y = plotTop(a.depth) + 0.012;
      const x0 = r.x, x1 = r.x + r.w, z0 = r.z, z1 = r.z + r.d;
      pos.push(x0, y, z0, x0, y, z1, x1, y, z1, x0, y, z0, x1, y, z1, x1, y, z0);
      for (const [x, z] of [[x0, z0], [x0, z1], [x1, z1], [x0, z0], [x1, z1], [x1, z0]]) uv.push(x / 4, z / 4);
    }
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
    cols.forEach((col, i) => this.plots.setColorAt(i, c.setHex(col)));
    if (this.plots.instanceColor) this.plots.instanceColor.needsUpdate = true;
  }

  /** Area hit by a raycast on the plots, or null. */
  areaOf(hit: THREE.Intersection): string | null {
    if (hit.object !== this.plots || hit.instanceId === undefined) return null;
    return (this.plots.userData.areaIds as string[])[hit.instanceId] ?? null;
  }

  /** Outline of the selected estate (null clears it); `dashed` areas are the ones it uses (shared quarter). */
  select(areaId: string | null): void {
    if (this.outline) { this.group.remove(this.outline); this.outline.geometry.dispose(); this.outline = null; }
    const a = areaId ? this.areas.find((x) => x.id === areaId) : null;
    if (!a) return;
    const r = insetRect(a.rect, 0.1), y = plotTop(a.depth) + 0.9;
    const pts: [number, number][] = [[r.x, r.z], [r.x + r.w, r.z], [r.x + r.w, r.z + r.d], [r.x, r.z + r.d], [r.x, r.z]];
    this.outline = new THREE.Mesh(flatGeometry(ribbonTris(pts, 0.55), y), this.outlineMat);
    this.outline.renderOrder = 6;
    this.outline.raycast = () => {};
    this.group.add(this.outline);
  }

  dispose(): void {
    this.select(null);
    for (const d of this.keep) d.dispose();
  }
}

/** A straight two-point line that passes over the rectangle without having a point near it. */
function crossesRect(l: [number, number][], r: { x: number; z: number; w: number; d: number }): boolean {
  const [[ax, az], [bx, bz]] = l;
  return Math.max(ax, bx) >= r.x && Math.min(ax, bx) <= r.x + r.w && Math.max(az, bz) >= r.z && Math.min(az, bz) <= r.z + r.d;
}
