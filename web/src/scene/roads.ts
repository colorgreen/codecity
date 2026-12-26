// Roads (routes) as flat ribbons merged into one mesh, highlighted roads, and import streets on demand.
import * as THREE from 'three';
import type { Building, Route } from '../types';
import type { Theme } from './theme';
import { modelTop } from '../logic/kinds';

export const ROAD_Y = 0.38;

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

function ribbonMesh(routes: Route[], width: number, y: number, mat: THREE.Material): [THREE.Mesh, number[]] {
  const pos: number[] = [];
  const triRoute: number[] = [];
  routes.forEach((r, i) => {
    const t = ribbon(r.points, width, y, pos);
    for (let k = 0; k < t; k++) triRoute.push(i);
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  // normals all up; flip winding irrelevant with DoubleSide
  const normals = new Float32Array(pos.length);
  for (let i = 1; i < normals.length; i += 3) normals[i] = 1;
  g.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  g.computeBoundingSphere();
  return [new THREE.Mesh(g, mat), triRoute];
}

export class RoadLayer {
  group = new THREE.Group();
  mesh: THREE.Mesh;
  private triRoute: number[];
  private sel: THREE.Mesh | null = null;
  private streets = new THREE.Group();
  private mat: THREE.MeshLambertMaterial;
  private selMat: THREE.MeshBasicMaterial;

  constructor(private routes: Route[], private theme: Theme) {
    this.mat = new THREE.MeshLambertMaterial({ color: theme.road, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    this.selMat = new THREE.MeshBasicMaterial({ color: theme.roadSel, side: THREE.DoubleSide, transparent: true, opacity: 0.85, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
    [this.mesh, this.triRoute] = ribbonMesh(routes, 1.6, ROAD_Y, this.mat);
    this.mesh.name = 'roads';
    this.group.add(this.mesh, this.streets);
  }

  routeOf(hit: THREE.Intersection): Route | null {
    if (hit.object !== this.mesh || hit.faceIndex == null) return null;
    return this.routes[this.triRoute[hit.faceIndex]] ?? null;
  }

  highlight(ids: Set<string>): void {
    if (this.sel) { this.group.remove(this.sel); this.sel.geometry.dispose(); this.sel = null; }
    const list = this.routes.filter((r) => ids.has(r.id));
    if (!list.length) return;
    [this.sel] = ribbonMesh(list, 2.1, ROAD_Y + 0.04, this.selMat);
    this.sel.renderOrder = 2;
    this.group.add(this.sel);
  }

  /** Import streets as arcs from one building to the files it imports (out) and that import it (in). */
  showStreets(from: Building | null, out: Building[], inn: Building[]): void {
    for (const c of this.streets.children) {
      const m = c as THREE.Mesh;
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
    }
    this.streets.clear();
    if (!from) return;
    const top = (b: Building) => new THREE.Vector3(b.x + b.w / 2, modelTop(b) + 0.8, b.z + b.d / 2);
    const add = (a: Building, b: Building, color: number) => {
      const p0 = top(a), p2 = top(b);
      const mid = p0.clone().lerp(p2, 0.5);
      mid.y = Math.max(p0.y, p2.y) + p0.distanceTo(p2) * 0.25 + 3;
      const curve = new THREE.QuadraticBezierCurve3(p0, mid, p2);
      const geo = new THREE.TubeGeometry(curve, 24, 0.22, 5, false);
      this.streets.add(new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color })));
    };
    for (const b of out) add(from, b, this.theme.street[0]);
    for (const b of inn) add(b, from, this.theme.street[1]);
  }

  dispose(): void {
    this.showStreets(null, [], []);
    this.mesh.geometry.dispose();
    this.sel?.geometry.dispose();
    this.mat.dispose();
    this.selMat.dispose();
  }
}
