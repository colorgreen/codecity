// Streets on demand: the imports of the selected building, estate or shape, routed on the network by the server and
// bundled per pair of estates. They are summed per network segment, kind and direction (logic/bands.ts) into ONE
// narrow band per segment and kind, on the right-hand side of travel, never wider than the road under it; inside the
// selected estate only a thin line, so lanes, doors and buildings stay visible. Sparse direction marks along runs, a
// wide invisible band for picking, a hover state and the selected street (lit at its own width).
import * as THREE from 'three';
import type { Rect, Segment } from '../types';
import type { Theme } from './theme';
import { bandLine, bandRuns, bandTris, headLine, laneBands, runChevrons, type Band, type BandNet } from '../logic/bands';
import { arrowHead, dashRuns, headSize } from '../logic/deps';
import { ribbon } from '../logic/polyline';
import { roadScale } from '../logic/network';
import type { XZ } from '../logic/network';
import { flatGeometry, polygonOffset } from './flat';
import { FLOW_Y, insideRect, THIN_FILL } from './flows';

/** out: imports of the selection ("Zależy od"), in: imported by it ("Używają go"), cargo: carries the selected shape, flow: makes up the selected flow */
export type StreetKind = 'out' | 'in' | 'internal' | 'cargo' | 'flow';
export interface StreetItem {
  /** the server's street id */
  id: string;
  kind: StreetKind;
  points: XZ[];
  /** network segments it rides, in travel order */
  segments: string[];
  /** the import roads this street stands for */
  roadIds: string[];
  count: number;
  cargo: string[];
  /** false: no arrowhead at its end (a bundle that goes on in its tails, logic/streetTails.ts) */
  head?: boolean;
  /** the last stretch of the bundle with the same id, from the far estate's entrance to one file's door */
  tail?: boolean;
}

const Y = FLOW_Y + 0.08;
const KINDS: StreetKind[] = ['flow', 'cargo', 'out', 'in', 'internal'];
/** Street band width by the number of imports it bundles (the road cap has the last word). */
export const streetWidth = (count: number): number => Math.min(0.9, 0.3 + 0.16 * Math.log2(1 + Math.max(1, count)));
/** Opacity of a selection's arrow where something stands in front of it. */
export const XRAY_OPACITY = 0.22;
export const STREET_COL = { flow: 0x8e5bd8, cargo: 0xc77dd6, internal: 0x8a8f99 };

/** Bands of the streets: thin, and a thin line inside the selected estate (`inside`). */
export function streetBands(items: StreetItem[], net: BandNet, roadWidth: (s: Segment) => number, scale: number, inside: Rect | null): Band[] {
  return laneBands(items.map((i) => ({ id: i.id, kind: i.kind, weight: i.count, segments: i.segments, points: i.points })), net,
    { order: KINDS, roadWidth, want: (w, kind) => streetWidth(w) * scale * (kind === 'internal' ? 0.45 : 1), fill: (s) => (insideRect(s, net.pts(s), inside) ? THIN_FILL : 0.7) });
}

export class StreetLayer {
  group = new THREE.Group();
  items: StreetItem[] = [];
  private pick: THREE.Mesh | null = null;
  private owner: number[] = [];
  private meshes: THREE.Mesh[] = [];
  private bands: Band[] = [];
  private hover: THREE.Mesh | null = null;
  private hoverId: string | null = null;
  private sel: THREE.Mesh | null = null;
  private selId: string | null = null;
  private mats: Record<StreetKind | 'hover' | 'sel' | 'pick' | 'marks', THREE.MeshBasicMaterial>;
  /** inside the selected estate the lanes are context, the buildings the subject: a calm, desaturated tint */
  private calm: Record<StreetKind, THREE.MeshBasicMaterial>;
  /** the selection's arrows where a building stands in front of them (no depth test, fainter): never hidden */
  private xray: Record<'out' | 'in', THREE.MeshBasicMaterial>;
  private sig = '';
  private scale = 1;
  private inside: Rect | null = null;

  constructor(theme: Theme, private net: BandNet, private roadWidth: (s: Segment, scale: number) => number) {
    const m = (color: number, f: number, opacity = 0.95) => new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, transparent: true, opacity, depthWrite: false, ...polygonOffset(f) });
    this.mats = {
      out: m(theme.street[0], -9), in: m(theme.street[1], -9), internal: m(STREET_COL.internal, -9, 0.8), cargo: m(STREET_COL.cargo, -9), flow: m(STREET_COL.flow, -9),
      hover: m(0xfff3c4, -11, 0.9), sel: m(0xffd21f, -10), pick: m(0, 0, 0), marks: m(0xffffff, -12, 0.9),
    };
    const ground = theme.name === 'night' ? 0x5c6270 : 0x9c958a;
    const c = (color: number) => m(calmTint(color, ground), -9, 0.75);
    this.calm = { out: c(theme.street[0]), in: c(theme.street[1]), internal: c(STREET_COL.internal), cargo: c(STREET_COL.cargo), flow: c(STREET_COL.flow) };
    const x = (color: number) => new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, transparent: true, opacity: XRAY_OPACITY, depthTest: false, depthWrite: false });
    this.xray = { out: x(theme.street[0]), in: x(theme.street[1]) };
  }

  get drawn(): readonly Band[] { return this.bands; }

  /** Streets to show; `inside` is the selected estate (its lanes get thin lines). */
  set(items: StreetItem[], inside: Rect | null = null): void {
    const sig = items.map((i) => i.id + i.kind).join('|') + '#' + (inside ? `${inside.x},${inside.z}` : '');
    if (sig === this.sig) return;
    this.sig = sig;
    this.inside = inside;
    this.clear();
    this.items = items;
    this.build();
  }

  setDetail(ppm: number): boolean {
    const scale = roadScale(ppm);
    if (scale === this.scale) return false;
    this.scale = scale;
    if (this.items.length) { const items = this.items, hover = this.hoverId, sel = this.selId; this.clear(); this.items = items; this.build(); this.setHover(hover); this.select(sel); }
    return true;
  }

  private build(): void {
    if (!this.items.length) return;
    const s = this.scale;
    this.bands = streetBands(this.items, this.net, (seg) => this.roadWidth(seg, s), s, this.inside);
    const calm = new Set(this.bands.filter((b) => { const sg = this.net.segs.get(b.seg); return !!sg && insideRect(sg, this.net.pts(sg), this.inside); }).map((b) => b.key));
    // the two directions of a selection differ in pattern, not only in colour: "Zależy od" (out) is a solid band,
    // "Używają go" (in) a dashed one; both carry chevrons and an arrowhead at the end, pointing the way of the import
    const byKey = new Map(this.bands.map((b) => [b.key, b]));
    const heads: Partial<Record<StreetKind, XZ[]>> = {};
    for (const it of this.items) {
      if ((it.kind !== 'out' && it.kind !== 'in') || it.head === false) continue;
      // at a door the head points along the drive into the lot
      const line = headLine({ id: it.id, kind: it.kind, weight: it.count, segments: it.segments, points: it.points }, byKey, this.net);
      // as wide as the street it lies on: in a tight lane a small head, never over the houses
      const widths = this.bands.filter((b) => b.kind === it.kind && b.ids.includes(it.id)).map((b) => b.width);
      const { len, half } = headSize(widths.length ? Math.min(...widths) : 0, s);
      (heads[it.kind] ??= []).push(...arrowHead(line, len, half));
    }
    for (const kind of KINDS) {
      const tris: XZ[] = [], quiet: XZ[] = [];
      for (const b of this.bands) {
        if (b.kind !== kind) continue;
        const into = calm.has(b.key) ? quiet : tris;
        if (kind === 'in') for (const d of dashRuns(bandLine(b, this.net), 3.2 * s, 2 * s)) into.push(...ribbon(d, b.width));
        else into.push(...bandTris(b, this.net));
      }
      const bands = tris.length;
      tris.push(...(heads[kind] ?? []));
      if (tris.length) this.add(new THREE.Mesh(flatGeometry(tris, Y), this.mats[kind]), 7);
      // the same band once more over whatever stands in front of it (a house between the camera and a lane inside an
      // estate): fainter, but the arrow never vanishes on its way to the door
      // (the heads stay out of it: over a house they hid the house)
      if (bands && (kind === 'out' || kind === 'in')) this.add(new THREE.Mesh(flatGeometry(tris.slice(0, bands), Y), this.xray[kind]), 6);
      if (quiet.length) this.add(new THREE.Mesh(flatGeometry(quiet, Y), this.calm[kind]), 7);
    }
    const marks: XZ[] = [];
    // no direction marks on the calm lanes inside the selected estate; a selection's own streets get them closer
    const dense = this.items.some((i) => i.kind === 'out' || i.kind === 'in');
    for (const r of bandRuns(this.bands.filter((b) => !calm.has(b.key)), this.net)) if (r.width >= 0.25) marks.push(...runChevrons(r.line, r.width * 0.7, (dense ? 12 : 26) * s, 6 * s));
    if (marks.length) this.add(new THREE.Mesh(flatGeometry(marks, Y + 0.01), this.mats.marks), 8);
    const pick: XZ[] = [];
    this.bands.forEach((b, k) => {
      const t = bandTris({ ...b, width: Math.max(b.width, 1.6 * s) }, this.net);
      pick.push(...t);
      for (let n = 0; n < t.length / 3; n++) this.owner.push(k);
    });
    this.pick = new THREE.Mesh(flatGeometry(pick, Y), this.mats.pick);
    this.pick.visible = false;
    this.group.add(this.pick);
  }

  private add(mesh: THREE.Mesh, order: number): void {
    mesh.renderOrder = order;
    mesh.raycast = () => {};
    this.meshes.push(mesh);
    this.group.add(mesh);
  }

  private clear(): void {
    this.setHover(null);
    this.select(null);
    for (const m of this.meshes) { this.group.remove(m); m.geometry.dispose(); }
    this.meshes = [];
    if (this.pick) { this.group.remove(this.pick); this.pick.geometry.dispose(); this.pick = null; }
    this.items = [];
    this.owner = [];
    this.bands = [];
  }

  get pickMesh(): THREE.Mesh | null { return this.pick; }

  /** The street under a click: of the streets a band carries, the one with the most imports. */
  itemOf(hit: THREE.Intersection): StreetItem | null {
    if (!this.pick || hit.object !== this.pick || hit.faceIndex == null) return null;
    const b = this.bands[this.owner[hit.faceIndex]];
    if (!b) return null;
    return b.ids.map((id) => this.items.find((i) => i.id === id)).filter((i): i is StreetItem => !!i).sort((x, y) => y.count - x.count)[0] ?? null;
  }

  private overlay(id: string | null, mat: THREE.MeshBasicMaterial, y: number, order: number): THREE.Mesh | null {
    if (!id) return null;
    const tris: XZ[] = [];
    for (const b of this.bands) if (b.ids.includes(id)) tris.push(...bandTris(b, this.net));
    if (!tris.length) return null;
    const m = new THREE.Mesh(flatGeometry(tris, y), mat);
    m.renderOrder = order;
    m.raycast = () => {};
    this.group.add(m);
    return m;
  }

  setHover(id: string | null): boolean {
    if (id === this.hoverId) return false;
    this.hoverId = id;
    if (this.hover) { this.group.remove(this.hover); this.hover.geometry.dispose(); }
    this.hover = this.overlay(id, this.mats.hover, Y + 0.03, 9);
    return true;
  }

  /** The selected street, lit at its own width. */
  select(id: string | null): void {
    this.selId = id;
    if (this.sel) { this.group.remove(this.sel); this.sel.geometry.dispose(); }
    this.sel = this.overlay(id, this.mats.sel, Y + 0.02, 8);
  }

  dispose(): void {
    this.clear();
    for (const m of [...Object.values(this.mats), ...Object.values(this.calm), ...Object.values(this.xray)]) m.dispose();
  }
}

/** A colour mostly turned to the ground's grey: the hue stays readable, the saturation goes. */
export function calmTint(color: number, ground: number, t = 0.68): number {
  const ch = (s: number) => Math.round(((color >> s) & 255) * (1 - t) + ((ground >> s) & 255) * t);
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}
