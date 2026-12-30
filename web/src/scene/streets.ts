// Streets on demand: the imports of the selected building, estate or shape, routed on the network by the server and
// bundled per pair of estates. They are summed per network segment, kind and direction (logic/bands.ts) into ONE
// band per segment and kind, never wider than the road under it. What the selection depends on and what uses it are
// drawn as roads of chevrons (logic/chevrons.ts) pointing from the dependent to what it depends on, over a faint band
// of the same hue: across the whole road where one direction runs, each on its own half where both do. A pair of
// estates depending on each other (`mutual`) takes the signal colour. Inside the selected estate only a thin line, so
// lanes, doors and buildings stay visible. The other kinds are plain bands with sparse direction marks. A wide
// invisible band for picking, a hover state and the selected street (lit under its chevrons at its own width).
import * as THREE from 'three';
import type { Rect, Segment } from '../types';
import type { Theme } from './theme';
import { bandRuns, bandTris, laneBands, runChevrons, type Band, type BandItem, type BandNet } from '../logic/bands';
import { chevronRuns, chevrons, chevronShape, signalled } from '../logic/chevrons';
import { roadScale } from '../logic/network';
import type { XZ } from '../logic/network';
import { flatGeometry, polygonOffset } from './flat';
import { depBandWidth, FLOW_Y, insideRect, THIN_FILL, type SelectionRoads } from './flows';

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
  /** the estate at its far end and the selection depend on each other (logic/web.ts) */
  mutual?: boolean;
  /** the estate at its far end */
  partner?: string | null;
  /** the last stretch of the bundle with the same id, from the far estate's entrance to one file's door */
  tail?: boolean;
  /** a street of a file with no building yet: the building or ghost (`ghost:<path>`) at its other end */
  far?: string;
}

const Y = FLOW_Y + 0.08;
type DepTone = 'out' | 'in' | 'mutual';
const DEP_TONES: DepTone[] = ['out', 'in', 'mutual'];
const KINDS: StreetKind[] = ['flow', 'cargo', 'out', 'in', 'internal'];
/** Width of a plain street band by the number of imports it bundles (the road cap has the last word). */
export const streetWidth = (count: number): number => Math.min(0.9, 0.3 + 0.16 * Math.log2(1 + Math.max(1, count)));
/** Width of a road of chevrons by its imports: at least `CHEVRON_MIN` of the road, so it reads from the whole map too. */
export const chevronWidth = (count: number, road: number, scale: number): number => Math.max(road * CHEVRON_MIN, (0.9 + 0.3 * Math.log2(1 + Math.max(1, count))) * scale);
export const CHEVRON_MIN = 0.62;
/** The kinds drawn as chevrons: the two directions of a selection. */
const isDep = (k: string): k is 'out' | 'in' => k === 'out' || k === 'in';
/** Opacity of the faint band under the chevrons. */
export const UNDER_OPACITY = 0.3;
/** Opacity of a selection's arrow where something stands in front of it. */
export const XRAY_OPACITY = 0.22;
export const STREET_COL = { flow: 0x8e5bd8, cargo: 0xc77dd6, internal: 0x8a8f99 };

/** Bands of the streets, a thin line inside the selected estate (`inside`); a dependency alone on its road is
 *  centred on it. `uses`: the resource uses drawn beside them (scene/flows.ts), which take their part of the road. */
export function streetBands(items: StreetItem[], net: BandNet, roadWidth: (s: Segment) => number, scale: number, inside: Rect | null, uses: BandItem[] = []): Band[] {
  return laneBands([...items.map((i) => ({ id: i.id, kind: i.kind, weight: i.count, segments: i.segments, points: i.points })), ...uses], net,
    { order: [...KINDS, 'use'], roadWidth, solo: items.some((i) => isDep(i.kind)),
      want: (w, kind, s) => (isDep(kind) ? chevronWidth(w, roadWidth(s), scale) : kind === 'use' ? depBandWidth(w) * 0.9 * scale : streetWidth(w) * scale * (kind === 'internal' ? 0.45 : 1)),
      fill: (s) => (insideRect(s, net.pts(s), inside) ? THIN_FILL : items.some((i) => isDep(i.kind)) ? 0.9 : 0.7) });
}

export class StreetLayer implements SelectionRoads {
  group = new THREE.Group();
  items: StreetItem[] = [];
  private pick: THREE.Mesh | null = null;
  private owner: number[] = [];
  private meshes: THREE.Mesh[] = [];
  private bands: Band[] = [];
  private useItems: BandItem[] = [];
  private useBands = new Map<string, Band>();
  private hover: THREE.Mesh | null = null;
  private hoverId: string | null = null;
  private sel: THREE.Mesh | null = null;
  private selId: string | null = null;
  private mats: Record<StreetKind | 'mutual' | 'hover' | 'sel' | 'pick' | 'marks', THREE.MeshBasicMaterial>;
  /** the faint band under the chevrons */
  private under: Record<DepTone, THREE.MeshBasicMaterial>;
  /** inside the selected estate the lanes are context, the buildings the subject: a calm, desaturated tint */
  private calm: Record<StreetKind, THREE.MeshBasicMaterial>;
  /** the selection's arrows where a building stands in front of them (no depth test, fainter): never hidden */
  private xray: Record<DepTone, THREE.MeshBasicMaterial>;
  private sig = '';
  private scale = 1;
  private inside: Rect | null = null;

  private net: BandNet;

  constructor(theme: Theme, private base: BandNet, private roadWidth: (s: Segment, scale: number) => number) {
    this.net = base;
    const m = (color: number, f: number, opacity = 0.95) => new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, transparent: true, opacity, depthWrite: false, ...polygonOffset(f) });
    this.mats = {
      out: m(theme.street[0], -11, 1), in: m(theme.street[1], -11, 1), mutual: m(theme.mutual, -11, 1), internal: m(STREET_COL.internal, -9, 0.8), cargo: m(STREET_COL.cargo, -9), flow: m(STREET_COL.flow, -9),
      hover: m(0xfff3c4, -10, 0.9), sel: m(0xffd21f, -10), pick: m(0, 0, 0), marks: m(0xffffff, -12, 0.9),
    };
    const ground = theme.name === 'night' ? 0x5c6270 : 0x9c958a;
    const c = (color: number) => m(calmTint(color, ground), -9, 0.75);
    this.calm = { out: c(theme.street[0]), in: c(theme.street[1]), internal: c(STREET_COL.internal), cargo: c(STREET_COL.cargo), flow: c(STREET_COL.flow) };
    // the haze of the far view takes the colour out of the map, never out of the web
    for (const k of DEP_TONES) this.mats[k].fog = false;
    const u = (color: number) => m(color, -9, UNDER_OPACITY);
    this.under = { out: u(theme.street[0]), in: u(theme.street[1]), mutual: u(theme.mutual) };
    const x = (color: number) => new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, transparent: true, opacity: XRAY_OPACITY, depthTest: false, depthWrite: false, fog: false });
    this.xray = { out: x(theme.street[0]), in: x(theme.street[1]), mutual: x(theme.mutual) };
  }

  get drawn(): readonly Band[] { return this.bands; }
  covered(): ReadonlySet<string> { return new Set(this.bands.filter((b) => isDep(b.kind)).map((b) => b.seg)); }
  uses(): ReadonlyMap<string, Band> { return this.useBands; }

  /**
   * Streets to show; `inside` is the selected estate (its lanes get thin lines), `uses` the resource uses drawn beside
   * them; `net`: the network they ride when it is not today's.
   */
  set(items: StreetItem[], inside: Rect | null = null, uses: BandItem[] = [], net: BandNet = this.base): void {
    const sig = items.map((i) => i.id + i.kind + (i.mutual ? '!' : '')).join('|') + '#' + (inside ? `${inside.x},${inside.z}` : '') + '#' + uses.map((u) => u.id).join('|');
    if (sig === this.sig) return;
    this.sig = sig;
    this.inside = inside;
    this.useItems = uses;
    this.clear();
    this.net = net;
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
    const all = streetBands(this.items, this.net, (seg) => this.roadWidth(seg, s), s, this.inside, this.useItems);
    this.bands = all.filter((b) => b.kind !== 'use');
    this.useBands = new Map(all.filter((b) => b.kind === 'use').map((b) => [b.key, b]));
    const calm = new Set(this.bands.filter((b) => { const sg = this.net.segs.get(b.seg); return !!sg && insideRect(sg, this.net.pts(sg), this.inside); }).map((b) => b.key));
    for (const kind of KINDS) {
      const tris: XZ[] = [], quiet: XZ[] = [];
      for (const b of this.bands) {
        if (b.kind !== kind) continue;
        if (calm.has(b.key)) quiet.push(...bandTris(b, this.net));
        else if (!isDep(kind)) tris.push(...bandTris(b, this.net));
      }
      if (tris.length) this.add(new THREE.Mesh(flatGeometry(tris, Y), this.mats[kind]), 7);
      if (quiet.length) this.add(new THREE.Mesh(flatGeometry(quiet, Y), this.calm[kind]), 7);
    }
    this.buildChevrons(this.bands.filter((b) => isDep(b.kind) && !calm.has(b.key)));
    const marks: XZ[] = [];
    // no direction marks on the calm lanes inside the selected estate; the chevrons are their own marks
    for (const r of bandRuns(this.bands.filter((b) => !isDep(b.kind) && !calm.has(b.key)), this.net)) if (r.width >= 0.25) marks.push(...runChevrons(r.line, r.width * 0.7, 26 * s, 6 * s));
    if (marks.length) this.add(new THREE.Mesh(flatGeometry(marks, Y + 0.01), this.mats.marks), 9);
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

  /**
   * The roads of chevrons: one mesh per tone. Where a mutual pair shares a road with one-way dependencies, a part of the
   * chevrons (its share, at least every third) carries the signal colour.
   */
  private buildChevrons(bands: Band[]): void {
    const by = new Map<string, StreetItem[]>();
    for (const i of this.items) { const l = by.get(i.id); if (l) l.push(i); else by.set(i.id, [i]); }
    const share = new Map<string, number>();
    for (const b of bands) {
      let all = 0, both = 0;
      for (const id of b.ids) { const i = by.get(id)?.[0]; if (i) { all += i.count; if (i.mutual) both += i.count; } }
      share.set(b.key, all ? both / all : 0);
    }
    const under: Record<DepTone, XZ[]> = { out: [], in: [], mutual: [] }, chev: Record<DepTone, XZ[]> = { out: [], in: [], mutual: [] };
    for (const b of bands) under[share.get(b.key)! >= 1 ? 'mutual' : (b.kind as DepTone)].push(...bandTris(b, this.net));
    for (const r of chevronRuns(bands, this.net, (b) => share.get(b.key)!.toFixed(2))) {
      const part = share.get(r.bands[0].key)!;
      chevrons(r.line, r.width, chevronShape(r.width, this.scale)).forEach((t, i) => chev[signalled(i, part) ? 'mutual' : (r.bands[0].kind as DepTone)].push(...t));
    }
    for (const tone of DEP_TONES) {
      if (under[tone].length) this.add(new THREE.Mesh(flatGeometry(under[tone], Y), this.under[tone]), 7);
      if (!chev[tone].length) continue;
      this.add(new THREE.Mesh(flatGeometry(chev[tone], Y + 0.03), this.mats[tone]), 9);
      // once more over whatever stands in front of them (a house between the camera and a lane inside an estate):
      // fainter, but the road never vanishes on its way to the door
      this.add(new THREE.Mesh(flatGeometry(chev[tone], Y + 0.03), this.xray[tone]), 6);
    }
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
    this.useBands = new Map();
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
    this.hover = this.overlay(id, this.mats.hover, Y + 0.02, 8);
    return true;
  }

  /** The selected street, lit at its own width under its chevrons. */
  select(id: string | null): void {
    this.selId = id;
    if (this.sel) { this.group.remove(this.sel); this.sel.geometry.dispose(); }
    this.sel = this.overlay(id, this.mats.sel, Y + 0.01, 8);
  }

  dispose(): void {
    this.clear();
    for (const m of [...Object.values(this.mats), ...Object.values(this.calm), ...Object.values(this.under), ...Object.values(this.xray)]) m.dispose();
  }
}

/** A colour mostly turned to the ground's grey: the hue stays readable, the saturation goes. */
export function calmTint(color: number, ground: number, t = 0.68): number {
  const ch = (s: number) => Math.round(((color >> s) & 255) * (1 - t) + ((ground >> s) & 255) * t);
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}
