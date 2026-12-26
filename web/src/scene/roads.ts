// Roads (routes through the gates) as flat ribbons merged into one mesh, with a wide invisible ribbon for picking,
// a hover ribbon and the highlighted roads.
import * as THREE from 'three';
import type { Route } from '../types';
import type { Theme } from './theme';

export const ROAD_Y = 0.38;
/** Width of the invisible ribbon that catches clicks on a road or street (generous on purpose). */
export const PICK_W = 4.5;

/** Triangles of a ribbon along a polyline; returns positions and the number of triangles. */
export function ribbon(points: [number, number][], width: number, y: number, out: number[]): number {
  let tris = 0;
  const hw = width / 2;
  for (let i = 1; i < points.length; i++) {
    const [ax, az] = points[i - 1];
    const [bx, bz] = points[i];
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 1e-6) continue;
    const ux = (bx - ax) / len, uz = (bz - az) / len;
    const nx = -uz * hw, nz = ux * hw;
    // extend by half width so joints overlap
    const sx = ax - ux * hw, sz = az - uz * hw, ex = bx + ux * hw, ez = bz + uz * hw;
    out.push(sx + nx, y, sz + nz, ex + nx, y, ez + nz, ex - nx, y, ez - nz);
    out.push(sx + nx, y, sz + nz, ex - nx, y, ez - nz, sx - nx, y, sz - nz);
    tris += 2;
  }
  return tris;
}

/** One mesh of ribbons along many polylines; `triOwner[face]` is the index of the polyline a triangle belongs to. */
export function ribbonMesh(lines: [number, number][][], width: number, y: number, mat: THREE.Material): [THREE.Mesh, number[]] {
  const pos: number[] = [];
  const triOwner: number[] = [];
  lines.forEach((pts, i) => {
    const t = ribbon(pts, width, y, pos);
    for (let k = 0; k < t; k++) triOwner.push(i);
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  // normals all up; winding irrelevant with DoubleSide
  const normals = new Float32Array(pos.length);
  for (let i = 1; i < normals.length; i += 3) normals[i] = 1;
  g.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  g.computeBoundingSphere();
  return [new THREE.Mesh(g, mat), triOwner];
}

const offset = (f: number) => ({ polygonOffset: true, polygonOffsetFactor: f, polygonOffsetUnits: f });

export class RoadLayer {
  group = new THREE.Group();
  mesh: THREE.Mesh;
  /** invisible, wide: raycasts ignore visibility, so this costs no draw call */
  pick: THREE.Mesh;
  private triRoute: number[];
  private sel: THREE.Mesh | null = null;
  private hover: THREE.Mesh | null = null;
  private hoverId: string | null = null;
  private mat: THREE.MeshLambertMaterial;
  private selMat: THREE.MeshBasicMaterial;
  private hoverMat: THREE.MeshBasicMaterial;

  constructor(private routes: Route[], theme: Theme) {
    this.mat = new THREE.MeshLambertMaterial({ color: theme.road, side: THREE.DoubleSide, ...offset(-2) });
    this.selMat = new THREE.MeshBasicMaterial({ color: theme.roadSel, side: THREE.DoubleSide, transparent: true, opacity: 0.85, depthWrite: false, ...offset(-4) });
    this.hoverMat = new THREE.MeshBasicMaterial({ color: 0xfff3c4, side: THREE.DoubleSide, transparent: true, opacity: 0.9, depthWrite: false, ...offset(-5) });
    const lines = routes.map((r) => r.points);
    [this.mesh, this.triRoute] = ribbonMesh(lines, 1.6, ROAD_Y, this.mat);
    this.mesh.name = 'roads';
    this.mesh.raycast = () => {};
    [this.pick] = ribbonMesh(lines, PICK_W, ROAD_Y, this.mat);
    this.pick.visible = false;
    this.pick.name = 'roads-pick';
    this.group.add(this.mesh, this.pick);
  }

  routeOf(hit: THREE.Intersection): Route | null {
    if (hit.object !== this.pick || hit.faceIndex == null) return null;
    return this.routes[this.triRoute[hit.faceIndex]] ?? null;
  }

  highlight(ids: Set<string>): void {
    if (this.sel) { this.group.remove(this.sel); this.sel.geometry.dispose(); this.sel = null; }
    const list = this.routes.filter((r) => ids.has(r.id));
    if (!list.length) return;
    [this.sel] = ribbonMesh(list.map((r) => r.points), 2.1, ROAD_Y + 0.04, this.selMat);
    this.sel.renderOrder = 2;
    this.sel.raycast = () => {};
    this.group.add(this.sel);
  }

  /** Hover state of one road (null clears). Returns true when something changed. */
  setHover(id: string | null): boolean {
    if (id === this.hoverId) return false;
    this.hoverId = id;
    if (this.hover) { this.group.remove(this.hover); this.hover.geometry.dispose(); this.hover = null; }
    const r = id ? this.routes.find((x) => x.id === id) : null;
    if (r) {
      [this.hover] = ribbonMesh([r.points], 2.6, ROAD_Y + 0.06, this.hoverMat);
      this.hover.renderOrder = 3;
      this.hover.raycast = () => {};
      this.group.add(this.hover);
    }
    return true;
  }

  dispose(): void {
    this.setHover(null);
    this.mesh.geometry.dispose();
    this.pick.geometry.dispose();
    this.sel?.geometry.dispose();
    this.mat.dispose();
    this.selMat.dispose();
    this.hoverMat.dispose();
  }
}
