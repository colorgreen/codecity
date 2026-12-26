// Streets on demand: imports of the selected building or estate (and the spokes of a shared building) as flat
// ground ribbons, one mesh per colour, with a wide invisible ribbon for picking, a hover state and the selected street.
import * as THREE from 'three';
import type { Theme } from './theme';
import { PICK_W, ROAD_Y, ribbonMesh } from './roads';

export type StreetKind = 'out' | 'in' | 'spoke' | 'cargo';
export interface StreetItem {
  /** selection id: the road id, or `spoke:<building>:<area>` for a spoke */
  id: string;
  kind: StreetKind;
  points: [number, number][];
  /** the import roads this street stands for */
  roadIds: string[];
}

/** L-shaped street from a to b along the ground axes (horizontal first). */
export function streetPath(a: { x: number; z: number }, b: { x: number; z: number }): [number, number][] {
  if (Math.abs(a.x - b.x) < 0.5 || Math.abs(a.z - b.z) < 0.5) return [[a.x, a.z], [b.x, b.z]];
  return [[a.x, a.z], [b.x, a.z], [b.x, b.z]];
}

const Y = ROAD_Y + 0.03;
const offset = (f: number) => ({ polygonOffset: true, polygonOffsetFactor: f, polygonOffsetUnits: f });

export class StreetLayer {
  group = new THREE.Group();
  items: StreetItem[] = [];
  private pick: THREE.Mesh | null = null;
  private owner: number[] = [];
  private meshes: THREE.Mesh[] = [];
  private hover: THREE.Mesh | null = null;
  private hoverId: string | null = null;
  private sel: THREE.Mesh | null = null;
  private mats: Record<StreetKind | 'hover' | 'sel' | 'pick', THREE.MeshBasicMaterial>;
  private sig = '';

  constructor(theme: Theme) {
    const m = (color: number, f: number, opacity = 0.95) => new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, transparent: true, opacity, depthWrite: false, ...offset(f) });
    this.mats = {
      out: m(theme.street[0], -6), in: m(theme.street[1], -6), spoke: m(0xd9822a, -6), cargo: m(0xc77dd6, -6),
      hover: m(0xfff3c4, -8), sel: m(0xffd21f, -7), pick: m(0, 0, 0),
    };
  }

  set(items: StreetItem[]): void {
    const sig = items.map((i) => i.id + i.kind).join('|');
    if (sig === this.sig) return;
    this.sig = sig;
    this.clear();
    this.items = items;
    if (!items.length) return;
    for (const kind of ['out', 'in', 'spoke', 'cargo'] as StreetKind[]) {
      const list = items.filter((i) => i.kind === kind);
      if (!list.length) continue;
      const [mesh] = ribbonMesh(list.map((i) => i.points), kind === 'spoke' ? 1.5 : 1.15, Y, this.mats[kind]);
      mesh.renderOrder = 3;
      mesh.raycast = () => {};
      this.meshes.push(mesh);
      this.group.add(mesh);
    }
    [this.pick, this.owner] = ribbonMesh(items.map((i) => i.points), PICK_W, Y, this.mats.pick);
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
  }

  get pickMesh(): THREE.Mesh | null { return this.pick; }

  itemOf(hit: THREE.Intersection): StreetItem | null {
    if (!this.pick || hit.object !== this.pick || hit.faceIndex == null) return null;
    return this.items[this.owner[hit.faceIndex]] ?? null;
  }

  private overlay(id: string | null, mat: THREE.MeshBasicMaterial, width: number, y: number): THREE.Mesh | null {
    const it = id ? this.items.find((i) => i.id === id) : null;
    if (!it) return null;
    const [m] = ribbonMesh([it.points], width, y, mat);
    m.renderOrder = 4;
    m.raycast = () => {};
    this.group.add(m);
    return m;
  }

  setHover(id: string | null): boolean {
    if (id === this.hoverId) return false;
    this.hoverId = id;
    if (this.hover) { this.group.remove(this.hover); this.hover.geometry.dispose(); }
    this.hover = this.overlay(id, this.mats.hover, 2.0, Y + 0.03);
    return true;
  }

  select(id: string | null): void {
    if (this.sel) { this.group.remove(this.sel); this.sel.geometry.dispose(); }
    this.sel = this.overlay(id, this.mats.sel, 1.9, Y + 0.02);
  }

  dispose(): void {
    this.clear();
    for (const m of Object.values(this.mats)) m.dispose();
  }
}
