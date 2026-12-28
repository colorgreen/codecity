// Sealed estates behind a wall (docs/contract.md, "Boundaries"): a low stone wall just inside the plot's border with
// merlons, one gatehouse at the estate's entrance (two squat towers and a lintel over the opening the lane comes in
// through), and a darker outline on the ground that keeps a couple of pixels on screen, so a walled estate still reads
// from the overview without shouting. Open estates keep their plain border. Four draw calls in all.
import * as THREE from 'three';
import type { Area, Network } from '../types';
import type { Theme } from './theme';
import { plotRing, plotTop } from './areas';
import { ribbonEdges, pointAtLength, polyLength, type XZ } from '../logic/polyline';
import { wallPlan } from '../logic/wall';
import { ModelBuilder } from './models';
import { LOD_PPM } from './buildings';

/** Wall height and thickness, the opening of the gate (metres). */
export const WALL = { h: 0.95, t: 0.5, gap: 3.4, inset: 0.95 };
const MERLON_STEP = 1.5;
/** merlons show from this many times the scene's detail threshold (pixels per metre) */
const MERLON_LOD = 4;

export interface SealedWall { areaId: string; path: XZ[]; ring: XZ[]; gate: { x: number; z: number; nx: number; nz: number }; y: number }

/** Walls of the sealed estates: the outline with its opening at the area's entrance node (or the middle of its north edge). */
export function sealedWalls(areas: readonly Area[], network: Network | null): SealedWall[] {
  const entrance = new Map<string, XZ>();
  for (const n of network?.nodes ?? []) if (n.kind === 'entrance' && n.refId && !entrance.has(n.refId)) entrance.set(n.refId, [n.x, n.z]);
  const out: SealedWall[] = [];
  // a sealed estate inside a sealed estate: the outer wall already says it (its card still does)
  const byId = new Map(areas.map((a) => [a.id, a]));
  const inSealed = (a: Area) => { for (let p = a.parentId ? byId.get(a.parentId) : undefined; p; p = p.parentId ? byId.get(p.parentId) : undefined) if (p.boundary?.sealed) return true; return false; };
  for (const a of areas) {
    if (!a.boundary?.sealed || inSealed(a)) continue;
    const ring = plotRing(a, WALL.inset);
    const e = entrance.get(a.id) ?? [a.rect.x + a.rect.w / 2, a.rect.z];
    const plan = wallPlan(ring, e, [a.rect.x + a.rect.w / 2, a.rect.z + a.rect.d / 2], WALL.gap);
    if (plan) out.push({ areaId: a.id, path: plan.path, ring, gate: plan.gate, y: plotTop(a.depth) });
  }
  return out;
}

/** A gatehouse at the origin facing +z (outwards): two squat towers with roofs flanking the opening, a lintel with a banner. */
function gatehouseGeometry(theme: Theme): THREE.BufferGeometry {
  const m = new ModelBuilder();
  const g = WALL.gap, tw = 1.25, x = g / 2 + tw / 2 - 0.1;
  for (const sx of [-1, 1]) {
    m.box(sx * x, 0, 0, tw, 2.1, tw, theme.tower);
    m.box(sx * x, 2.1, 0, tw + 0.12, 0.14, tw + 0.12, theme.wallTop);
    m.pyramid(sx * x, 2.24, 0, tw + 0.1, tw + 0.1, 0.9, theme.roofTower);
    m.box(sx * x, 1.2, tw / 2 + 0.005, 0.18, 0.34, 0.01, 0x3b3d46, 1);
  }
  m.box(0, 1.45, 0, g + 0.3, 0.55, 0.85, theme.wall);
  m.box(0, 2.0, 0, g + 0.3, 0.1, 0.95, theme.wallTop);
  m.box(0, 1.25, 0.43, 0.7, 0.62, 0.02, 0x8c3b2e);
  m.box(0, 1.5, 0.44, 0.3, 0.2, 0.01, 0xd9ad2a);
  return m.build();
}

export class WallLayer {
  group = new THREE.Group();
  walls: SealedWall[];
  private merlons: THREE.InstancedMesh | null = null;
  private keep: { dispose(): void }[] = [];
  private far = false;
  private outlineMat: THREE.ShaderMaterial | null = null;

  constructor(areas: readonly Area[], network: Network | null, theme: Theme) {
    this.walls = sealedWalls(areas, network);
    if (!this.walls.length) return;
    // the wall: a prism along each outline (top, both faces, end caps), stone with a lighter top
    const pos: number[] = [], col: number[] = [];
    const cw = new THREE.Color(theme.wall), ct = new THREE.Color(theme.wallTop);
    const quad = (a: number[], b: number[], c: number[], d: number[], k: THREE.Color) => {
      pos.push(...a, ...b, ...c, ...a, ...c, ...d);
      for (let i = 0; i < 6; i++) col.push(k.r, k.g, k.b);
    };
    const merl: THREE.Matrix4[] = [];
    for (const w of this.walls) {
      const { left, right } = ribbonEdges(w.path, WALL.t);
      const y0 = w.y - 0.02, y1 = w.y + WALL.h;
      for (let i = 1; i < left.length; i++) {
        const l0 = left[i - 1], l1 = left[i], r0 = right[i - 1], r1 = right[i];
        quad([l0[0], y1, l0[1]], [l1[0], y1, l1[1]], [r1[0], y1, r1[1]], [r0[0], y1, r0[1]], ct);
        quad([r0[0], y0, r0[1]], [r0[0], y1, r0[1]], [r1[0], y1, r1[1]], [r1[0], y0, r1[1]], cw);
        quad([l1[0], y0, l1[1]], [l1[0], y1, l1[1]], [l0[0], y1, l0[1]], [l0[0], y0, l0[1]], cw);
      }
      for (const [l, r] of [[left[0], right[0]], [right[right.length - 1], left[left.length - 1]]] as const) {
        quad([l[0], y0, l[1]], [l[0], y1, l[1]], [r[0], y1, r[1]], [r[0], y0, r[1]], cw);
      }
      const L = polyLength(w.path);
      for (let s = MERLON_STEP / 2; s < L - 0.3; s += MERLON_STEP) {
        const p = pointAtLength(w.path, s);
        merl.push(new THREE.Matrix4().compose(new THREE.Vector3(p.x, y1, p.z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(-p.dz, p.dx)), new THREE.Vector3(0.55, 0.28, WALL.t + 0.04)));
      }
    }
    const g = this.k(new THREE.BufferGeometry());
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.computeVertexNormals();
    g.computeBoundingSphere();
    const mat = this.k(new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, side: THREE.DoubleSide }));
    const wall = new THREE.Mesh(g, mat);
    wall.name = 'walls';
    wall.raycast = () => {};
    this.group.add(wall);
    if (merl.length) {
      const box = this.k(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0));
      this.merlons = new THREE.InstancedMesh(box, this.k(new THREE.MeshLambertMaterial({ color: theme.wallTop })), merl.length);
      merl.forEach((m, i) => this.merlons!.setMatrixAt(i, m));
      this.merlons.name = 'wall-merlons';
      this.merlons.raycast = () => {};
      this.merlons.computeBoundingSphere();
      this.group.add(this.merlons);
    }
    // gatehouses, one per sealed estate, facing out of the estate
    const gh = new THREE.InstancedMesh(this.k(gatehouseGeometry(theme)), this.k(new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true })), this.walls.length);
    this.walls.forEach((w, i) => gh.setMatrixAt(i, new THREE.Matrix4().compose(new THREE.Vector3(w.gate.x, w.y - 0.02, w.gate.z),
      new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(w.gate.nx, w.gate.nz)), new THREE.Vector3(1, 1, 1))));
    gh.name = 'gatehouses';
    gh.raycast = () => {};
    gh.computeBoundingSphere();
    this.group.add(gh);
    this.group.add(this.outline(theme));
  }

  private k<T extends { dispose(): void }>(x: T): T { this.keep.push(x); return x; }

  /**
   * The far outline: the whole outline (also across the opening) as a dark ground band that is never thinner than
   * about two pixels, so a walled estate reads from the overview. Close up it hides under the wall.
   */
  private outline(theme: Theme): THREE.Mesh {
    const pos: number[] = [], off: number[] = [];
    for (const w of this.walls) {
      const ring = [...w.ring, w.ring[0], w.ring[1]];
      const { left, right } = ribbonEdges(ring, 2);
      for (let i = 1; i < ring.length; i++) {
        const n0 = [(right[i - 1][0] - left[i - 1][0]) / 2, (right[i - 1][1] - left[i - 1][1]) / 2], n1 = [(right[i][0] - left[i][0]) / 2, (right[i][1] - left[i][1]) / 2];
        const a = ring[i - 1], b = ring[i], y = w.y + 0.03;
        pos.push(a[0], y, a[1], b[0], y, b[1], b[0], y, b[1], a[0], y, a[1], b[0], y, b[1], a[0], y, a[1]);
        off.push(-n0[0], -n0[1], -n1[0], -n1[1], n1[0], n1[1], -n0[0], -n0[1], n1[0], n1[1], n0[0], n0[1]);
      }
    }
    const g = this.k(new THREE.BufferGeometry());
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('offset', new THREE.Float32BufferAttribute(off, 2));
    g.computeBoundingSphere();
    if (g.boundingSphere) g.boundingSphere.radius += 30;
    this.outlineMat = this.k(new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3,
      uniforms: { color: { value: new THREE.Color(theme.name === 'night' ? 0x23201b : 0x5a5142) }, opacity: { value: theme.name === 'night' ? 0.75 : 0.62 } },
      vertexShader: `attribute vec2 offset;
        void main() {
          vec4 c = modelMatrix * vec4(position, 1.0);
          float dist = length((viewMatrix * c).xyz);
          float hw = max(0.42, dist * 0.0011);
          gl_Position = projectionMatrix * viewMatrix * vec4(c.x + offset.x * hw, c.y, c.z + offset.y * hw, 1.0);
        }`,
      fragmentShader: `uniform vec3 color; uniform float opacity;
        void main() { gl_FragColor = vec4(color, opacity);
#include <colorspace_fragment>
        }`,
    }));
    const m = new THREE.Mesh(g, this.outlineMat);
    m.name = 'wall-outline';
    m.renderOrder = 1;
    m.raycast = () => {};
    return m;
  }

  /** Merlons only close up (they would shimmer from afar); true when it changed. */
  setDetail(ppm: number): boolean {
    // the merlons are a close-up detail (more than half the wall's triangles, sub-pixel from afar)
    const far = ppm < LOD_PPM * MERLON_LOD;
    if (far === this.far) return false;
    this.far = far;
    if (this.merlons) this.merlons.visible = !far;
    return true;
  }

  dispose(): void { for (const d of this.keep) d.dispose(); this.merlons?.dispose(); }
}
