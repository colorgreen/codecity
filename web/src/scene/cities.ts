// City walls with corner towers, gatehouses with banners, district tiles.
import * as THREE from 'three';
import type { City, District, Gate, Route } from '../types';
import type { Theme } from './theme';
import { posterns, wallSegments } from '../logic/walls';
import { setTRS, unitBox, unitCone, unitCylinder } from './geometries';
import { bannerGate, buildBanners, disposeBanner } from './banners';

export const WALL_H = 4.2;
export const TILE_H = 0.3;
const WALL_T = 1.4;

export class CityLayer {
  group = new THREE.Group();
  gatePick: THREE.InstancedMesh;
  private disposables: { dispose(): void }[] = [];
  private banners: THREE.Mesh[] = [];

  constructor(cities: City[], districts: District[], private gates: Gate[], theme: Theme, routes: Route[] = []) {
    const lambert = (color: number) => this.keep(new THREE.MeshLambertMaterial({ color }));
    // city floor and district tiles
    const box = this.keep(unitBox());
    const floor = new THREE.InstancedMesh(box, lambert(0xffffff), cities.length);
    cities.forEach((c, i) => {
      setTRS(floor, i, c.rect.x + c.rect.w / 2, 0, c.rect.z + c.rect.d / 2, c.rect.w, 0.12, c.rect.d);
      floor.setColorAt(i, new THREE.Color(theme.district[1]).lerp(new THREE.Color(theme.ground), 0.55));
    });
    const tiles = new THREE.InstancedMesh(box, lambert(0xffffff), Math.max(1, districts.length));
    districts.forEach((d, i) => {
      setTRS(tiles, i, d.rect.x + d.rect.w / 2, 0, d.rect.z + d.rect.d / 2, d.rect.w, TILE_H, d.rect.d);
      tiles.setColorAt(i, new THREE.Color(theme.district[i % 2]));
    });
    tiles.count = districts.length;
    this.group.add(floor, tiles);

    // walls, crenellations and towers
    const posts = posterns(cities, gates, routes);
    const segs = cities.flatMap((c) => wallSegments(c.rect, [...gates.filter((g) => g.cityId === c.id), ...posts.filter((p) => p.cityId === c.id)]));
    const walls = new THREE.InstancedMesh(box, lambert(theme.wall), segs.length);
    const merlons: [number, number, number][] = [];
    segs.forEach((s, i) => {
      const len = Math.hypot(s.x2 - s.x1, s.z2 - s.z1);
      const rot = Math.atan2(s.z2 - s.z1, s.x2 - s.x1);
      setTRS(walls, i, (s.x1 + s.x2) / 2, 0, (s.z1 + s.z2) / 2, len + WALL_T, WALL_H, WALL_T, -rot);
      for (let t = 1.1; t < len - 0.6; t += 2.4) {
        const f = t / len;
        merlons.push([s.x1 + (s.x2 - s.x1) * f, s.z1 + (s.z2 - s.z1) * f, -rot]);
      }
    });
    const merl = new THREE.InstancedMesh(box, lambert(theme.wallTop), Math.max(1, merlons.length));
    merlons.forEach(([x, z, r], i) => setTRS(merl, i, x, WALL_H, z, 1.1, 0.8, WALL_T * 1.05, r));
    merl.count = merlons.length;
    const corners = cities.flatMap((c) => {
      const r = c.rect;
      return [[r.x, r.z], [r.x + r.w, r.z], [r.x, r.z + r.d], [r.x + r.w, r.z + r.d]] as [number, number][];
    });
    const cyl = this.keep(unitCylinder(10));
    const cone = this.keep(unitCone(10));
    const towers = new THREE.InstancedMesh(cyl, lambert(theme.tower), corners.length);
    const roofs = new THREE.InstancedMesh(cone, lambert(theme.roofTower), corners.length);
    corners.forEach(([x, z], i) => {
      setTRS(towers, i, x, 0, z, 4.6, WALL_H + 3.4, 4.6);
      setTRS(roofs, i, x, WALL_H + 3.4, z, 5.4, 3.6, 5.4);
    });
    this.group.add(walls, merl, towers, roofs);

    // gatehouses: two pillars, a lintel, a roof and a banner on both faces
    const n = Math.max(1, gates.length);
    const pillars = new THREE.InstancedMesh(box, lambert(theme.tower), n * 2);
    const lintels = new THREE.InstancedMesh(box, lambert(theme.wallTop), n);
    const groofs = new THREE.InstancedMesh(box, lambert(theme.roofTower), n);
    this.gatePick = new THREE.InstancedMesh(box, this.keep(new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, colorWrite: false })), n);
    gates.forEach((g, i) => {
      const along = g.side === 'N' || g.side === 'S';
      const rot = along ? 0 : Math.PI / 2;
      const half = g.width / 2 + 0.9;
      const [ax, az] = along ? [1, 0] : [0, 1];
      setTRS(pillars, i * 2, g.x - ax * half, 0, g.z - az * half, 1.8, WALL_H + 2.4, 2.8, rot);
      setTRS(pillars, i * 2 + 1, g.x + ax * half, 0, g.z + az * half, 1.8, WALL_H + 2.4, 2.8, rot);
      setTRS(lintels, i, g.x, WALL_H + 0.6, g.z, g.width + 3.6, 1.8, 2.6, rot);
      setTRS(groofs, i, g.x, WALL_H + 2.4, g.z, g.width + 4.2, 0.5, 3.2, rot);
      setTRS(this.gatePick, i, g.x, 0, g.z, g.width + 4, WALL_H + 5, 6, rot);
    });
    for (const m of [pillars, lintels, groofs]) m.count = gates.length;
    this.gatePick.count = gates.length;
    this.group.add(pillars, lintels, groofs, this.gatePick);
    this.banners = buildBanners(gates, theme.name === 'night', WALL_H + 0.6);
    if (this.banners.length) this.group.add(...this.banners);
    for (const o of this.group.children) {
      if (!(o instanceof THREE.InstancedMesh)) continue;
      o.instanceMatrix.needsUpdate = true;
      if (o.instanceColor) o.instanceColor.needsUpdate = true;
      o.computeBoundingSphere();
    }
  }

  private keep<T extends { dispose(): void }>(x: T): T { this.disposables.push(x); return x; }

  gateOf(hit: THREE.Intersection): Gate | null {
    if (hit.object === this.gatePick && hit.instanceId !== undefined) return this.gates[hit.instanceId] ?? null;
    const id = bannerGate(hit);
    return id ? this.gates.find((g) => g.id === id) ?? null : null;
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose();
    for (const b of this.banners) disposeBanner(b);
    for (const o of this.group.children) if (o instanceof THREE.InstancedMesh) o.dispose();
  }
}
