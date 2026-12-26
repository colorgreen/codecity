// Carts driving along routes: requests go out loaded with crates, responses come back with sacks.
import * as THREE from 'three';
import type { Route } from '../types';
import { buildPath, roundTrip, type Path } from '../logic/route';
import { setTRS, unitBox, unitCylinder } from './geometries';
import { ROAD_Y } from './roads';

const CAP = 600;
const SPEED = 9; // metres per second

interface Cart { route: number; s: number; speed: number }

export class CartLayer {
  group = new THREE.Group();
  body: THREE.InstancedMesh;
  crate: THREE.InstancedMesh;
  sack: THREE.InstancedMesh;
  private paths: Path[];
  private carts: Cart[] = [];
  private crateOwner: number[] = [];
  private sackOwner: number[] = [];
  private bodyOwner: number[] = [];

  constructor(private routes: Route[]) {
    this.paths = routes.map((r) => buildPath(r.points));
    const mk = (geo: THREE.BufferGeometry, color: number) => {
      const m = new THREE.InstancedMesh(geo, new THREE.MeshLambertMaterial({ color }), CAP);
      m.count = 0;
      m.frustumCulled = false;
      this.group.add(m);
      return m;
    };
    this.body = mk(unitBox(), 0x7a5230);
    this.crate = mk(unitBox(), 0xf0a830);
    this.sack = mk(unitCylinder(8), 0x2bb3a0);
  }

  /** Replace the traffic: focus routes get several carts each, ambient routes one. */
  setTraffic(focus: number[], ambient: number[]): void {
    this.carts = [];
    const add = (ri: number, n: number) => {
      const len = Math.max(10, this.paths[ri].length);
      for (let k = 0; k < n; k++) this.carts.push({ route: ri, s: (k * 2) / n + ((ri * 0.37) % 1), speed: SPEED / len });
    };
    const fset = new Set(focus);
    for (const ri of focus) add(ri, 3);
    for (const ri of ambient) if (!fset.has(ri)) add(ri, 1);
    if (this.carts.length > CAP) this.carts.length = CAP;
  }

  get active(): boolean { return this.carts.length > 0; }

  update(dt: number): void {
    let nb = 0, nc = 0, ns = 0;
    this.bodyOwner.length = this.crateOwner.length = this.sackOwner.length = 0;
    for (const c of this.carts) {
      c.s = (c.s + dt * c.speed) % 2;
      const p = roundTrip(this.paths[c.route], c.s, 0.5);
      const y = ROAD_Y + 0.25;
      setTRS(this.body, nb, p.x, y, p.z, 1.3, 0.55, 2.2, p.angle);
      this.bodyOwner[nb++] = c.route;
      if (p.returning) {
        setTRS(this.sack, ns, p.x, y + 0.55, p.z, 1.0, 0.8, 1.0, p.angle);
        this.sackOwner[ns++] = c.route;
      } else {
        setTRS(this.crate, nc, p.x, y + 0.55, p.z, 1.1, 0.8, 1.5, p.angle);
        this.crateOwner[nc++] = c.route;
      }
    }
    this.body.count = nb; this.crate.count = nc; this.sack.count = ns;
    for (const m of [this.body, this.crate, this.sack]) { m.instanceMatrix.needsUpdate = true; m.boundingSphere = null; }
  }

  /** Position of the first cart on a route, for follow mode. */
  firstOn(ri: number): { x: number; z: number; angle: number } | null {
    const c = this.carts.find((x) => x.route === ri);
    return c ? roundTrip(this.paths[c.route], c.s, 0.5) : null;
  }

  routeOf(hit: THREE.Intersection): Route | null {
    if (hit.instanceId === undefined) return null;
    const owner = hit.object === this.body ? this.bodyOwner : hit.object === this.crate ? this.crateOwner
      : hit.object === this.sack ? this.sackOwner : null;
    const ri = owner?.[hit.instanceId];
    return ri === undefined ? null : this.routes[ri];
  }

  dispose(): void {
    for (const m of [this.body, this.crate, this.sack]) { m.geometry.dispose(); (m.material as THREE.Material).dispose(); m.dispose(); }
  }
}
