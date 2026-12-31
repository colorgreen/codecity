// The planned road network on the ground: one merged mesh for the avenues (curved ribbons with round joints and a
// darker kerb), one for lanes and drives with a thin kerb, the ferry as a dashed line on the
// water, an invisible wide mesh for picking, and overlays for highlighted and hovered segments. Bridge decks are
// drawn by scene/bridges.ts.
import * as THREE from 'three';
import type { Segment, World } from '../types';
import type { Theme } from './theme';
import { NetIndex, roadScale, roadTris, segLoad, segmentWidth, type XZ } from '../logic/network';
import { dashes, dedupePts, ribbon } from '../logic/polyline';
import { flatGeometry, polygonOffset, pushColor } from './flat';
import { WATER_Y } from './levels';

export const ROAD_Y = 0.38;
/** Width of the invisible ribbon that catches clicks on a road or street (generous on purpose). */
export const PICK_W = 4.5;
const KERB = 0.35;
/** The highlighted roads beside the web of a selected estate: this much of the highlight in the road's own colour. */
const QUIET = 0.38;
/** the kerb of lanes and drives: thin, but without it a lane has nearly the colour of the estate's ground */
const MINOR_KERB = 0.16;

export const widthOf = (s: Segment): number => segmentWidth(s.level, segLoad(s));

export class NetworkLayer {
  group = new THREE.Group();
  /** invisible, wide: raycasts ignore visibility, so this costs no draw call */
  pick: THREE.Mesh;
  private minor: THREE.Mesh;
  private minorKerb: THREE.Mesh;
  private minorMat: THREE.MeshLambertMaterial;
  private minorKerbMat: THREE.MeshLambertMaterial;
  private majorMat: THREE.MeshLambertMaterial;
  private kerbMat: THREE.MeshLambertMaterial;
  private ferryMat: THREE.MeshBasicMaterial;
  private owner: string[] = [];
  private sel: THREE.Mesh | null = null;
  private hover: THREE.Mesh | null = null;
  private hoverId: string | null = null;
  private selMat: THREE.MeshBasicMaterial;
  private quietMat: THREE.MeshBasicMaterial;
  private hoverMat: THREE.MeshBasicMaterial;
  private keep: { dispose(): void }[] = [];

  private segs: Segment[];
  private drawn: THREE.Object3D[] = [];
  private drawnKeep: { dispose(): void }[] = [];
  /** the far-view road scale the meshes were built at (see roadScale) */
  scale = 0;

  constructor(world: World, public idx: NetIndex, private theme: Theme) {
    const segs = this.segs = world.network.segments.filter((s) => idx.segs.has(s.id));
    this.minorMat = this.k(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, ...polygonOffset(-2) }));
    this.minorKerbMat = this.k(new THREE.MeshLambertMaterial({ color: theme.net.kerb, side: THREE.DoubleSide, ...polygonOffset(-1) }));
    this.majorMat = this.k(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, ...polygonOffset(-2) }));
    this.kerbMat = this.k(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, ...polygonOffset(-1) }));
    this.ferryMat = this.k(new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.85, depthWrite: false }));
    this.minor = new THREE.Mesh(new THREE.BufferGeometry(), this.minorMat);
    this.minorKerb = new THREE.Mesh(new THREE.BufferGeometry(), this.minorKerbMat);
    this.build(1);
    // picking: every segment as a wide ribbon (bridges are picked as bridges, see scene/bridges.ts)
    const pickTris: XZ[] = [];
    for (const s of segs) {
      if (s.level === 'bridge') continue;
      const t = ribbon(dedupePts(idx.pts(s)), Math.max(PICK_W * (s.level === 'avenue' || s.level === 'ferry' ? 1 : 0.6), widthOf(s) + 1));
      pickTris.push(...t);
      for (let i = 0; i < t.length / 3; i++) this.owner.push(s.id);
    }
    this.pick = new THREE.Mesh(this.k(flatGeometry(pickTris, ROAD_Y)), this.k(new THREE.MeshBasicMaterial()));
    this.pick.visible = false;
    this.pick.name = 'roads-pick';
    this.group.add(this.pick);
    this.selMat = this.k(new THREE.MeshBasicMaterial({ color: theme.roadSel, side: THREE.DoubleSide, transparent: true, opacity: 0.9, depthWrite: false, ...polygonOffset(-4) }));
    this.quietMat = this.k(this.selMat.clone());
    // opaque: its round joints overlap
    this.quietMat.opacity = 1;
    this.quietMat.color.setHex(theme.net.avenue).lerp(new THREE.Color(theme.roadSel), QUIET);
    this.hoverMat = this.k(new THREE.MeshBasicMaterial({ color: 0xfff3c4, side: THREE.DoubleSide, transparent: true, opacity: 0.9, depthWrite: false, ...polygonOffset(-5) }));
  }

  private k<T extends { dispose(): void }>(x: T): T { this.keep.push(x); return x; }

  /** The road meshes at a far-view scale (widths times `scale`). */
  private build(scale: number): void {
    this.scale = scale;
    for (const o of this.drawn) this.group.remove(o);
    for (const d of this.drawnKeep) d.dispose();
    this.drawn = [];
    this.drawnKeep = [];
    const theme = this.theme, idx = this.idx, segs = this.segs;
    const w = (s: Segment) => widthOf(s) * scale;
    const mesh = (tris: XZ[], y: number, mat: THREE.Material, color: number | ((i: number) => number)) => {
      const rgba: number[] = [];
      for (let i = 0; i < tris.length; i++) pushColor(rgba, typeof color === 'number' ? color : color(i), 1, 1);
      const g = flatGeometry(tris, y, rgba);
      this.drawnKeep.push(g);
      const m = new THREE.Mesh(g, mat);
      m.raycast = () => {};
      return m;
    };
    const avenues = segs.filter((s) => s.level === 'avenue');
    const minorS = segs.filter((s) => s.level === 'lane' || s.level === 'drive');
    const major = mesh(roadTris(avenues, idx, w), ROAD_Y, this.majorMat, theme.net.avenue);
    major.name = 'roads-major';
    const kerb = mesh(roadTris(avenues, idx, w, KERB), ROAD_Y - 0.03, this.kerbMat, theme.net.kerb);
    kerb.name = 'roads-kerb';
    // lanes and drives in one mesh, each with its own colour
    const minorTris: XZ[] = [], minorCol: number[] = [];
    for (const s of minorS) {
      const t = roadTris([s], idx, w);
      minorTris.push(...t);
      for (let i = 0; i < t.length; i++) minorCol.push(theme.net[s.level]);
    }
    const joints = roadTris(minorS, idx, w).slice(minorTris.length);
    // one by one: the joints of a big town are more values than a call takes as arguments
    for (const j of joints) { minorTris.push(j); minorCol.push(theme.net.lane); }
    const rgba: number[] = [];
    for (let i = 0; i < minorTris.length; i++) pushColor(rgba, minorCol[i], 1, 1);
    this.minor.geometry.dispose();
    this.minor.geometry = flatGeometry(minorTris, ROAD_Y, rgba);
    this.minor.raycast = () => {};
    this.minor.name = 'roads-minor';
    this.minor.renderOrder = 1;
    this.minorKerb.geometry.dispose();
    this.minorKerb.geometry = flatGeometry(roadTris(minorS, idx, w, MINOR_KERB * scale), ROAD_Y - 0.02);
    this.minorKerb.raycast = () => {};
    this.minorKerb.name = 'roads-minor-kerb';
    const ferryTris: XZ[] = [];
    for (const s of segs.filter((x) => x.level === 'ferry')) ferryTris.push(...dashes(dedupePts(idx.pts(s)), 3, 2.4, w(s)));
    const ferry = mesh(ferryTris, WATER_Y + 0.08, this.ferryMat, theme.net.ferry);
    ferry.name = 'roads-ferry';
    this.drawn = [kerb, major, ferry];
    this.group.add(kerb, major, this.minorKerb, this.minor, ferry);
  }

  /** Level of detail by pixels per metre: from far away every road, lanes and drives too, is drawn wider; none vanishes. Returns true when something changed. */
  setDetail(ppm: number): boolean {
    const scale = roadScale(ppm);
    if (scale === this.scale) return false;
    this.build(scale);
    return true;
  }

  segmentOf(hit: THREE.Intersection): string | null {
    if (hit.object !== this.pick || hit.faceIndex == null) return null;
    return this.owner[hit.faceIndex] ?? null;
  }

  private overlay(ids: Iterable<string>, lines: XZ[][], mat: THREE.Material, grow: number, y: number, order: number): THREE.Mesh | null {
    const segs = [...new Set(ids)].map((id) => this.idx.segs.get(id)).filter((s): s is Segment => !!s);
    const tris = roadTris(segs, this.idx, (s) => widthOf(s) * (s.level === 'bridge' ? 1 : this.scale || 1), grow);
    for (const l of lines) tris.push(...ribbon(dedupePts(l), 2.1));
    if (!tris.length) return null;
    const m = new THREE.Mesh(flatGeometry(tris, y), mat);
    m.renderOrder = order;
    m.raycast = () => {};
    this.group.add(m);
    return m;
  }

  /** Highlight segments (routes of the selection); `lines` are polylines of routes an older server sent without a network; `quiet`: a pale tint. */
  highlight(ids: Iterable<string>, lines: XZ[][] = [], quiet = false): void {
    if (this.sel) { this.group.remove(this.sel); this.sel.geometry.dispose(); }
    this.sel = this.overlay(ids, lines, quiet ? this.quietMat : this.selMat, 0.2, ROAD_Y + 0.03, 2);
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
    for (const d of this.drawnKeep) d.dispose();
    this.minor.geometry.dispose();
    this.minorKerb.geometry.dispose();
    for (const d of this.keep) d.dispose();
  }
}
