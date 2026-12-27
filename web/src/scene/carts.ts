// Carts driving along routes and streets. A cart's load shows the data shape it carries: an entity rides as a small
// granary, a schema as a stack of crates, a type as a little library; a cart without cargo drives empty.
import * as THREE from 'three';
import type { ShapeKind } from '../types';
import { buildPath, roundTrip, type Path } from '../logic/route';
import { setTRS, unitBox } from './geometries';
import { ROAD_Y } from './network';
import { cargoGeometry } from './models';

const CAP = 600;
const SPEED = 9; // metres per second
const KINDS: ShapeKind[] = ['entity', 'schema', 'type'];

/** One lane of traffic: a route (through a gate) or a street (import). */
export interface Traffic {
  owner: { type: 'route' | 'street'; id: string };
  points: [number, number][];
  /** cargo on the way out (request / first shape) and back (response) */
  out: ShapeKind | null;
  back: ShapeKind | null;
  carts: number;
}

interface Cart { lane: number; s: number; speed: number }

export class CartLayer {
  group = new THREE.Group();
  body: THREE.InstancedMesh;
  loads: Record<ShapeKind, THREE.InstancedMesh>;
  private lanes: Traffic[] = [];
  private paths: Path[] = [];
  private carts: Cart[] = [];
  private owners = new Map<THREE.InstancedMesh, number[]>();
  private sig = '';

  constructor() {
    const mk = (geo: THREE.BufferGeometry, mat: THREE.Material) => {
      const m = new THREE.InstancedMesh(geo, mat, CAP);
      m.count = 0;
      m.frustumCulled = false;
      this.group.add(m);
      this.owners.set(m, []);
      return m;
    };
    this.body = mk(unitBox(), new THREE.MeshLambertMaterial({ color: 0x7a5230 }));
    const loadMat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
    this.loads = Object.fromEntries(KINDS.map((k) => [k, mk(cargoGeometry(k), loadMat)])) as Record<ShapeKind, THREE.InstancedMesh>;
  }

  get meshes(): THREE.InstancedMesh[] { return [this.body, ...KINDS.map((k) => this.loads[k])]; }

  /** Replace the traffic (kept when unchanged so carts do not jump). */
  setTraffic(lanes: Traffic[]): void {
    const sig = lanes.map((l) => `${l.owner.id}:${l.carts}:${l.out}:${l.back}`).join('|');
    if (sig === this.sig) return;
    this.sig = sig;
    this.lanes = lanes;
    this.paths = lanes.map((l) => buildPath(l.points));
    this.carts = [];
    lanes.forEach((l, li) => {
      const len = Math.max(10, this.paths[li].length);
      for (let k = 0; k < l.carts; k++) this.carts.push({ lane: li, s: (k * 2) / l.carts + ((li * 0.37) % 1), speed: SPEED / len });
    });
    if (this.carts.length > CAP) this.carts.length = CAP;
  }

  get active(): boolean { return this.carts.length > 0; }

  update(dt: number): void {
    let nb = 0;
    const n: Record<ShapeKind, number> = { entity: 0, schema: 0, type: 0 };
    for (const o of this.owners.values()) o.length = 0;
    const bodyOwner = this.owners.get(this.body)!;
    for (const c of this.carts) {
      c.s = (c.s + dt * c.speed) % 2;
      const lane = this.lanes[c.lane];
      const p = roundTrip(this.paths[c.lane], c.s, 0.5);
      const y = ROAD_Y + 0.25;
      setTRS(this.body, nb, p.x, y, p.z, 1.3, 0.55, 2.2, p.angle);
      bodyOwner[nb++] = c.lane;
      const load = p.returning ? lane.back : lane.out;
      if (load) {
        const m = this.loads[load];
        setTRS(m, n[load], p.x, y + 0.55, p.z, 1.25, 1.25, 1.25, p.angle);
        this.owners.get(m)![n[load]++] = c.lane;
      }
    }
    this.body.count = nb;
    for (const k of KINDS) this.loads[k].count = n[k];
    for (const m of this.meshes) { m.instanceMatrix.needsUpdate = true; m.boundingSphere = null; }
  }

  /** Position of the first cart of a lane owner, for follow mode. */
  firstOn(ownerId: string): { x: number; z: number; angle: number } | null {
    const c = this.carts.find((x) => this.lanes[x.lane].owner.id === ownerId);
    return c ? roundTrip(this.paths[c.lane], c.s, 0.5) : null;
  }

  ownerOf(hit: THREE.Intersection): Traffic['owner'] | null {
    if (hit.instanceId === undefined) return null;
    const li = this.owners.get(hit.object as THREE.InstancedMesh)?.[hit.instanceId];
    return li === undefined ? null : this.lanes[li]?.owner ?? null;
  }

  dispose(): void {
    for (const m of this.meshes) { m.geometry.dispose(); m.dispose(); }
    (this.body.material as THREE.Material).dispose();
    (this.loads.entity.material as THREE.Material).dispose();
  }
}
