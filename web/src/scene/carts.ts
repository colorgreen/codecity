// Carts driving along traffic lines ("Ruch"). A cart's load shows the data shape it carries: an entity rides as a small
// granary, a schema as a stack of crates, a type as a little library; a cart without cargo drives empty. A one-way
// lane (one traffic line) tints body and load with its kind, so a request and its response read apart.
import * as THREE from 'three';
import type { ShapeKind } from '../types';
import { buildPath, pointAt, roundTrip, type Path } from '../logic/route';
import { setTRS, unitBox } from './geometries';
import { ROAD_Y } from './network';
import { cargoGeometry } from './models';

const CAP = 600;
const SPEED = 9; // metres per second
const KINDS: ShapeKind[] = ['entity', 'schema', 'type'];

/** One lane of traffic: a route (through a gate) or a street (import). */
export interface Traffic {
  owner: { type: 'route' | 'street' | 'traffic' | 'usecase'; id: string };
  points: [number, number][];
  /** cargo on the way out (request / first shape) and back (response) */
  out: ShapeKind | null;
  back: ShapeKind | null;
  carts: number;
  /** one way only (a traffic line), with a tint for body and load and a side offset from the line */
  oneWay?: boolean;
  tint?: number;
  side?: number;
}

const BODY = new THREE.Color(0x5b5e63), WHITE = new THREE.Color(0xffffff);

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
  /** carts grow from far away so they stay visible (about 9 px long), at most 3.2 times their size */
  private size = 1;

  constructor() {
    const mk = (geo: THREE.BufferGeometry, mat: THREE.Material) => {
      const m = new THREE.InstancedMesh(geo, mat, CAP);
      m.count = 0;
      m.frustumCulled = false;
      this.group.add(m);
      this.owners.set(m, []);
      return m;
    };
    this.body = mk(unitBox(), new THREE.MeshLambertMaterial({ color: 0xffffff }));
    const loadMat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
    this.loads = Object.fromEntries(KINDS.map((k) => [k, mk(cargoGeometry(k), loadMat)])) as Record<ShapeKind, THREE.InstancedMesh>;
    // per-instance colours exist from the start (a lane may tint its carts)
    for (const m of this.meshes) for (let i = 0; i < CAP; i++) m.setColorAt(i, m === this.body ? BODY : WHITE);
  }

  get meshes(): THREE.InstancedMesh[] { return [this.body, ...KINDS.map((k) => this.loads[k])]; }

  /** Replace the traffic (kept when unchanged so carts do not jump). */
  setTraffic(lanes: Traffic[]): void {
    const sig = lanes.map((l) => `${l.owner.id}:${l.carts}:${l.out}:${l.back}:${l.tint ?? ''}:${l.side ?? ''}:${l.points.length}:${l.points[0]?.[0].toFixed(2)}`).join('|');
    if (sig === this.sig) return;
    this.sig = sig;
    this.lanes = lanes;
    this.paths = lanes.map((l) => buildPath(l.points));
    this.carts = [];
    lanes.forEach((l, li) => {
      const len = Math.max(10, this.paths[li].length);
      const span = l.oneWay ? 1 : 2;
      for (let k = 0; k < l.carts; k++) this.carts.push({ lane: li, s: ((k * span) / l.carts + ((li * 0.37) % 1)) % span, speed: SPEED / len });
    });
    if (this.carts.length > CAP) this.carts.length = CAP;
  }

  get active(): boolean { return this.carts.length > 0; }

  /** Minimum size on screen by zoom (pixels per metre); true when it changed. */
  setDetail(ppm: number): boolean {
    const want = Math.min(3.2, Math.max(1, 9 / (2.2 * Math.max(0.05, ppm))));
    const size = Math.round(want * 4) / 4;
    if (size === this.size) return false;
    this.size = size;
    if (this.carts.length) this.update(0);
    return true;
  }

  update(dt: number): void {
    let nb = 0;
    const n: Record<ShapeKind, number> = { entity: 0, schema: 0, type: 0 };
    for (const o of this.owners.values()) o.length = 0;
    const bodyOwner = this.owners.get(this.body)!;
    const tint = new THREE.Color(), soft = new THREE.Color();
    for (const c of this.carts) {
      const lane = this.lanes[c.lane];
      c.s = (c.s + dt * c.speed) % (lane.oneWay ? 1 : 2);
      const p = lane.oneWay ? oneWay(this.paths[c.lane], c.s, lane.side ?? 0) : roundTrip(this.paths[c.lane], c.s, 0.5);
      const k = this.size, y = ROAD_Y + 0.25;
      setTRS(this.body, nb, p.x, y, p.z, 1.3 * k, 0.55 * k, 2.2 * k, p.angle);
      if (lane.tint !== undefined) tint.setHex(lane.tint); else tint.copy(BODY);
      this.body.setColorAt(nb, tint);
      bodyOwner[nb++] = c.lane;
      const load = p.returning ? lane.back : lane.out;
      if (load) {
        const m = this.loads[load];
        setTRS(m, n[load], p.x, y + 0.55 * k, p.z, 1.25 * k, 1.25 * k, 1.25 * k, p.angle);
        m.setColorAt(n[load], lane.tint !== undefined ? soft.copy(WHITE).lerp(tint, 0.55) : WHITE);
        this.owners.get(m)![n[load]++] = c.lane;
      }
    }
    this.body.count = nb;
    for (const k of KINDS) this.loads[k].count = n[k];
    for (const m of this.meshes) {
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
      m.boundingSphere = null;
    }
  }

  /** Position of the first cart of a lane owner, for follow mode. */
  firstOn(ownerId: string): { x: number; z: number; angle: number } | null {
    const c = this.carts.find((x) => this.lanes[x.lane].owner.id === ownerId);
    if (!c) return null;
    const lane = this.lanes[c.lane];
    return lane.oneWay ? oneWay(this.paths[c.lane], c.s, lane.side ?? 0) : roundTrip(this.paths[c.lane], c.s, 0.5);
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

/** A one-way trip along the line (s in [0, 1)), shifted sideways by `side` (right of travel). */
function oneWay(path: Path, s: number, side: number): { x: number; z: number; angle: number; returning: boolean } {
  const p = pointAt(path, s);
  return { x: p.x - Math.cos(p.angle) * side, z: p.z + Math.sin(p.angle) * side, angle: p.angle, returning: false };
}
