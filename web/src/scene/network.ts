// The planned road network on the ground: one merged mesh for highways and avenues (with a darker kerb and centre
// dashes on highways), one for lanes and drives that fades in when the camera comes close, small towers at the city
// exits, an invisible wide mesh for picking, and overlays for highlighted and hovered segments.
import * as THREE from 'three';
import type { NetNode, Segment, World } from '../types';
import type { Theme } from './theme';
import { NetIndex, isMajor, minorOpacity, roadQuads, segLoad, segmentWidth, type Quad, type XZ } from '../logic/network';
import { flatGeometry, polygonOffset, pushColor, quadTris, ribbonTris } from './flat';
import { setTRS, unitCone, unitCylinder } from './geometries';
import { WALL_H } from './cities';

export const ROAD_Y = 0.38;
/** Width of the invisible ribbon that catches clicks on a road or street (generous on purpose). */
export const PICK_W = 4.5;
const KERB = 0.35;

export const widthOf = (s: Segment): number => segmentWidth(s.level, segLoad(s));

export class NetworkLayer {
  group = new THREE.Group();
  /** invisible, wide: raycasts ignore visibility, so this costs no draw call */
  pick: THREE.Mesh;
  private minor: THREE.Mesh;
  private minorMat: THREE.MeshLambertMaterial;
  private owner: string[] = [];
  private sel: THREE.Mesh | null = null;
  private hover: THREE.Mesh | null = null;
  private hoverId: string | null = null;
  private selMat: THREE.MeshBasicMaterial;
  private hoverMat: THREE.MeshBasicMaterial;
  private keep: { dispose(): void }[] = [];
  private detail = -1;

  constructor(world: World, public idx: NetIndex, theme: Theme) {
    const segs = world.network.segments.filter((s) => idx.segs.has(s.id));
    const quads = roadQuads(segs, idx.nodes, widthOf);
    const col = (q: Quad) => theme.net[q.level];
    const mesh = (list: Quad[], y: number, mat: THREE.Material, color: (q: Quad) => number) => {
      const rgba: number[] = [];
      for (const q of list) pushColor(rgba, color(q), 1, 6);
      const m = new THREE.Mesh(this.k(flatGeometry(quadTris(list), y, rgba)), mat);
      m.raycast = () => {};
      return m;
    };
    const lambert = (o: THREE.MeshLambertMaterialParameters) => this.k(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, ...o }));
    const majorQ = quads.filter((q) => isMajor(q.level)), minorQ = quads.filter((q) => !isMajor(q.level));
    const major = mesh(majorQ, ROAD_Y, lambert(polygonOffset(-2)), col);
    major.name = 'roads-major';
    const kerb = mesh(roadQuads(segs.filter((s) => isMajor(s.level)), idx.nodes, widthOf, KERB), ROAD_Y - 0.03, lambert(polygonOffset(-1)), () => theme.net.kerb);
    kerb.name = 'roads-kerb';
    this.minorMat = lambert({ ...polygonOffset(-2), transparent: true, depthWrite: false });
    this.minor = mesh(minorQ, ROAD_Y, this.minorMat, col);
    this.minor.name = 'roads-minor';
    this.minor.renderOrder = 1;
    const dashes = mesh(this.dashQuads(segs.filter((s) => s.level === 'highway')), ROAD_Y + 0.015, lambert(polygonOffset(-3)), () => theme.net.dash);
    dashes.name = 'roads-dashes';
    this.group.add(kerb, major, this.minor, dashes);
    // picking: every segment as a wide ribbon
    const pickTris: XZ[] = [];
    for (const s of segs) {
      const [a, b] = idx.ends(s);
      const t = ribbonTris([[a.x, a.z], [b.x, b.z]], Math.max(PICK_W * (isMajor(s.level) ? 1 : 0.6), widthOf(s) + 1));
      pickTris.push(...t);
      for (let i = 0; i < t.length / 3; i++) this.owner.push(s.id);
    }
    this.pick = new THREE.Mesh(this.k(flatGeometry(pickTris, ROAD_Y)), this.k(new THREE.MeshBasicMaterial()));
    this.pick.visible = false;
    this.pick.name = 'roads-pick';
    this.group.add(this.pick);
    this.selMat = this.k(new THREE.MeshBasicMaterial({ color: theme.roadSel, side: THREE.DoubleSide, transparent: true, opacity: 0.9, depthWrite: false, ...polygonOffset(-4) }));
    this.hoverMat = this.k(new THREE.MeshBasicMaterial({ color: 0xfff3c4, side: THREE.DoubleSide, transparent: true, opacity: 0.9, depthWrite: false, ...polygonOffset(-5) }));
    this.exits(world.network.nodes.filter((n) => n.kind === 'exit'), world, theme);
  }

  private k<T extends { dispose(): void }>(x: T): T { this.keep.push(x); return x; }

  /** Short pale dashes down the middle of highways. */
  private dashQuads(segs: Segment[]): Quad[] {
    const out: Quad[] = [];
    for (const s of segs) {
      const [a, b] = this.idx.ends(s);
      const len = Math.hypot(b.x - a.x, b.z - a.z);
      if (len < 6) continue;
      const ux = (b.x - a.x) / len, uz = (b.z - a.z) / len, hw = 0.12, nx = -uz * hw, nz = ux * hw;
      for (let t = 3; t + 2 < len - 2; t += 5) {
        const sx = a.x + ux * t, sz = a.z + uz * t, ex = sx + ux * 2, ez = sz + uz * 2;
        out.push({ level: 'highway', pts: [[sx + nx, sz + nz], [ex + nx, ez + nz], [ex - nx, ez - nz], [sx - nx, sz - nz]] });
      }
    }
    return out;
  }

  /** Two little towers flanking each exit (postern) in a city wall. */
  private exits(list: NetNode[], world: World, theme: Theme): void {
    if (!list.length) return;
    const posts = new THREE.InstancedMesh(this.k(unitCylinder(8)), this.k(new THREE.MeshLambertMaterial({ color: theme.tower })), list.length * 2);
    const caps = new THREE.InstancedMesh(this.k(unitCone(8)), this.k(new THREE.MeshLambertMaterial({ color: theme.roofTower })), list.length * 2);
    list.forEach((n, i) => {
      const r = world.cities.find((c) => c.id === n.cityId)?.rect;
      const ns = r ? Math.abs(n.z - r.z) < 0.01 || Math.abs(n.z - r.z - r.d) < 0.01 : false;
      const [ax, az] = ns ? [1, 0] : [0, 1];
      for (const k of [0, 1]) {
        const sgn = k ? 1 : -1, x = n.x + ax * 3.4 * sgn, z = n.z + az * 3.4 * sgn;
        setTRS(posts, i * 2 + k, x, 0, z, 2.2, WALL_H + 1.4, 2.2);
        setTRS(caps, i * 2 + k, x, WALL_H + 1.4, z, 2.8, 2, 2.8);
      }
    });
    for (const m of [posts, caps]) { m.instanceMatrix.needsUpdate = true; m.computeBoundingSphere(); m.raycast = () => {}; m.name = 'exits'; this.k(m); }
    this.group.add(posts, caps);
  }

  /** Level of detail by pixels per metre: lanes and drives fade in when close. Returns true when something changed. */
  setDetail(ppm: number): boolean {
    const o = Math.round(minorOpacity(ppm) * 20) / 20;
    if (o === this.detail) return false;
    this.detail = o;
    this.minor.visible = o > 0;
    this.minorMat.opacity = o;
    this.minorMat.transparent = o < 1;
    this.minorMat.depthWrite = o >= 1;
    this.minorMat.needsUpdate = true;
    return true;
  }

  segmentOf(hit: THREE.Intersection): string | null {
    if (hit.object !== this.pick || hit.faceIndex == null) return null;
    return this.owner[hit.faceIndex] ?? null;
  }

  private overlay(ids: Iterable<string>, lines: XZ[][], mat: THREE.Material, grow: number, y: number, order: number): THREE.Mesh | null {
    const segs = [...new Set(ids)].map((id) => this.idx.segs.get(id)).filter((s): s is Segment => !!s);
    const tris = quadTris(roadQuads(segs, this.idx.nodes, widthOf, grow));
    for (const l of lines) tris.push(...ribbonTris(l, 2.1));
    if (!tris.length) return null;
    const m = new THREE.Mesh(flatGeometry(tris, y), mat);
    m.renderOrder = order;
    m.raycast = () => {};
    this.group.add(m);
    return m;
  }

  /** Highlight segments (routes of the selection); `lines` are polylines of routes an older server sent without a network. */
  highlight(ids: Iterable<string>, lines: XZ[][] = []): void {
    if (this.sel) { this.group.remove(this.sel); this.sel.geometry.dispose(); }
    this.sel = this.overlay(ids, lines, this.selMat, 0.2, ROAD_Y + 0.03, 2);
  }

  /** Hover state of a set of segments under a key (null clears). Returns true when something changed. */
  setHover(key: string | null, ids: string[] = []): boolean {
    if (key === this.hoverId) return false;
    this.hoverId = key;
    if (this.hover) { this.group.remove(this.hover); this.hover.geometry.dispose(); this.hover = null; }
    if (key) this.hover = this.overlay(ids, [], this.hoverMat, 0.35, ROAD_Y + 0.05, 3);
    return true;
  }

  dispose(): void {
    this.setHover(null);
    this.highlight([]);
    for (const d of this.keep) d.dispose();
  }
}
