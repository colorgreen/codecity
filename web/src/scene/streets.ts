// Streets on demand: the imports of the selected building, estate or shape, routed on the network by the server and
// bundled per pair of estates. Each street is a narrow directed band on its road (right-hand side of travel, with an
// arrowhead), one mesh per colour, with a wide invisible band for picking, a hover state and the selected street.
// Streets going the same way on a road lie on top of each other (one band that branches), so they never spread over
// the lots beside a narrow lane; opposite directions keep to opposite sides.
import * as THREE from 'three';
import type { Theme } from './theme';
import { bandTriangles } from '../logic/flows';
import type { XZ } from '../logic/network';
import { flatGeometry, polygonOffset } from './flat';
import { FLOW_Y } from './flows';

/** out: imports of the selection, in: imported by it, cargo: carries the selected shape, flow: makes up the selected flow */
export type StreetKind = 'out' | 'in' | 'cargo' | 'flow';
export interface StreetItem {
  /** the server's street id */
  id: string;
  kind: StreetKind;
  points: XZ[];
  /** the import roads this street stands for */
  roadIds: string[];
  count: number;
  cargo: string[];
}

const Y = FLOW_Y + 0.08;
/** Street band width by the number of imports it bundles. */
export const streetWidth = (count: number): number => Math.min(0.9, 0.42 + 0.16 * Math.log2(1 + Math.max(1, count)));
/** Side offset of a street band: just right of the centre line. */
export const streetOffset = (width: number): number => 0.18 + width / 2;
export const STREET_COL = { flow: 0x8e5bd8, cargo: 0xc77dd6 };

export class StreetLayer {
  group = new THREE.Group();
  items: StreetItem[] = [];
  private pick: THREE.Mesh | null = null;
  private owner: number[] = [];
  private meshes: THREE.Mesh[] = [];
  private geo = new Map<string, { offset: number[]; width: number }>();
  private hover: THREE.Mesh | null = null;
  private hoverId: string | null = null;
  private sel: THREE.Mesh | null = null;
  private mats: Record<StreetKind | 'hover' | 'sel' | 'pick', THREE.MeshBasicMaterial>;
  private sig = '';

  constructor(theme: Theme) {
    const m = (color: number, f: number, opacity = 0.95) => new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, transparent: true, opacity, depthWrite: false, ...polygonOffset(f) });
    this.mats = {
      out: m(theme.street[0], -9), in: m(theme.street[1], -9), cargo: m(STREET_COL.cargo, -9), flow: m(STREET_COL.flow, -9),
      hover: m(0xfff3c4, -11, 0.9), sel: m(0xffd21f, -10), pick: m(0, 0, 0),
    };
  }

  set(items: StreetItem[]): void {
    const sig = items.map((i) => i.id + i.kind).join('|');
    if (sig === this.sig) return;
    this.sig = sig;
    this.clear();
    this.items = items;
    if (!items.length) return;
    for (const i of items) { const w = streetWidth(i.count); this.geo.set(i.id, { offset: [streetOffset(w)], width: w }); }
    for (const kind of ['out', 'in', 'cargo', 'flow'] as StreetKind[]) {
      const tris: XZ[] = [];
      for (const i of items) if (i.kind === kind) { const g = this.geo.get(i.id)!; tris.push(...bandTriangles(i.points, g.offset, g.width)); }
      if (!tris.length) continue;
      const mesh = new THREE.Mesh(flatGeometry(tris, Y), this.mats[kind]);
      mesh.renderOrder = 7;
      mesh.raycast = () => {};
      this.meshes.push(mesh);
      this.group.add(mesh);
    }
    const pick: XZ[] = [];
    items.forEach((i, k) => {
      const g = this.geo.get(i.id)!;
      const t = bandTriangles(i.points, g.offset, g.width + 2);
      pick.push(...t);
      for (let n = 0; n < t.length / 3; n++) this.owner.push(k);
    });
    this.pick = new THREE.Mesh(flatGeometry(pick, Y), this.mats.pick);
    this.pick.visible = false;
    this.group.add(this.pick);
  }

  private clear(): void {
    this.setHover(null);
    this.select(null);
    for (const m of this.meshes) { this.group.remove(m); m.geometry.dispose(); }
    this.meshes = [];
    if (this.pick) { this.group.remove(this.pick); this.pick.geometry.dispose(); this.pick = null; }
    this.items = [];
    this.owner = [];
    this.geo.clear();
  }

  get pickMesh(): THREE.Mesh | null { return this.pick; }

  itemOf(hit: THREE.Intersection): StreetItem | null {
    if (!this.pick || hit.object !== this.pick || hit.faceIndex == null) return null;
    return this.items[this.owner[hit.faceIndex]] ?? null;
  }

  private overlay(id: string | null, mat: THREE.MeshBasicMaterial, grow: number, y: number, order: number): THREE.Mesh | null {
    const it = id ? this.items.find((i) => i.id === id) : null;
    if (!it) return null;
    const g = this.geo.get(it.id)!;
    const m = new THREE.Mesh(flatGeometry(bandTriangles(it.points, g.offset, g.width + grow), y), mat);
    m.renderOrder = order;
    m.raycast = () => {};
    this.group.add(m);
    return m;
  }

  setHover(id: string | null): boolean {
    if (id === this.hoverId) return false;
    this.hoverId = id;
    if (this.hover) { this.group.remove(this.hover); this.hover.geometry.dispose(); }
    this.hover = this.overlay(id, this.mats.hover, 0.5, Y + 0.03, 9);
    return true;
  }

  /** The selected street, found by any of its roads. */
  select(id: string | null): void {
    if (this.sel) { this.group.remove(this.sel); this.sel.geometry.dispose(); }
    this.sel = this.overlay(id, this.mats.sel, 0.7, Y - 0.02, 6);
  }

  dispose(): void {
    this.clear();
    for (const m of Object.values(this.mats)) m.dispose();
  }
}
