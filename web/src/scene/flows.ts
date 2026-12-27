// The dependency layer ("Zależności", the plan): one conduit per flow along its points, laid at the right-hand side
// of the road from the dependent estate to the one it depends on, as wide as its number of imports, coloured by its
// flags, with static direction marks (nothing moves on the plan). A conduit is a coloured core in a dark casing.
// One mesh of casings, one of cores and one of marks (vertex colours with alpha, restyled in place for selection
// and dimming), an invisible mesh for picking and an outline for the selected flow.
import * as THREE from 'three';
import type { Flow } from '../types';
import type { Theme } from './theme';
import { FLOW_ALLOWED_COL, FLOW_COL, FLOW_FORBIDDEN_COL, bandTriangles, chevronTriangles, flowLook, flowOffsets, flowWeight, flowWidth, type FlowLook } from '../logic/flows';
import type { RuleState } from '../logic/plan';
import type { XZ } from '../logic/network';
import { flatGeometry, polygonOffset, pushColor } from './flat';
import { ROAD_Y } from './network';

export const FLOW_Y = ROAD_Y + 0.08;
export type FlowState = 'normal' | 'on' | 'dim';
/** From this band scale on (zoomed far out) clean flows calm down (thin, translucent, the smallest hidden). */
export const FAR_SCALE = 2.5;

interface Item { flow: Flow; offset: number[]; width: number; look: FlowLook; band: [number, number]; chev: [number, number]; casing: [number, number] }

export class FlowLayer {
  group = new THREE.Group();
  pick: THREE.Mesh;
  private band: THREE.Mesh;
  private chev: THREE.Mesh;
  private casing: THREE.Mesh;
  private items: Item[] = [];
  private owner: number[] = [];
  private outline: THREE.Mesh | null = null;
  private outlineMat: THREE.MeshBasicMaterial;
  private hoverMesh: THREE.Mesh | null = null;
  private hoverMat: THREE.MeshBasicMaterial;
  private hoverId: string | null = null;
  private sig = '';
  private keep: { dispose(): void }[] = [];

  private scale = 0;
  private styleArgs: [boolean, (f: Flow) => FlowState, string | null, (f: Flow) => RuleState] = [true, () => 'normal', null, () => 'none'];
  private geoKey = '';

  constructor(private flows: Flow[], private theme: Theme) {
    this.outlineMat = this.k(new THREE.MeshBasicMaterial({ color: 0xffd21f, transparent: true, opacity: 0.95, depthWrite: false, side: THREE.DoubleSide, ...polygonOffset(-5) }));
    this.hoverMat = this.k(new THREE.MeshBasicMaterial({ color: 0xfff3c4, transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide, ...polygonOffset(-8) }));
    const mat = (f: number) => this.k(new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide, ...polygonOffset(f) }));
    this.band = new THREE.Mesh(new THREE.BufferGeometry(), mat(-6));
    this.chev = new THREE.Mesh(new THREE.BufferGeometry(), mat(-7));
    this.casing = new THREE.Mesh(new THREE.BufferGeometry(), mat(-5));
    this.casing.renderOrder = 3;
    this.casing.name = 'flow-casings';
    this.pick = new THREE.Mesh(new THREE.BufferGeometry(), this.k(new THREE.MeshBasicMaterial()));
    this.band.renderOrder = 4;
    this.chev.renderOrder = 5;
    this.band.name = 'flows';
    this.chev.name = 'flow-chevrons';
    for (const m of [this.band, this.chev, this.casing]) m.raycast = () => {};
    this.pick.visible = false;
    this.group.add(this.casing, this.band, this.chev, this.pick);
    this.build(1);
  }

  /**
   * Band widths follow the zoom: from far away bands get wider (up to 5x) so a flow stays a few pixels wide on a big
   * map; close up they keep their width in metres. Returns true when the geometry was rebuilt.
   */
  setDetail(ppm: number): boolean {
    const want = Math.min(5, Math.max(1, 2.6 / (Math.max(0.05, ppm) * 0.45)));
    const steps = [1, 1.25, 1.6, 2, 2.5, 3.2, 4, 5];
    const scale = steps.find((x) => x >= want * 0.95) ?? 5;
    if (scale === this.scale) return false;
    this.build(scale);
    return true;
  }

  get far(): boolean { return this.scale >= FAR_SCALE; }

  private looksFor(state: (f: Flow) => FlowState, selected: string | null, rule: (f: Flow) => RuleState): Map<string, FlowLook> {
    const far = this.far;
    return new Map(this.flows.filter((f) => f.points.length >= 2).map((f) => [f.id, flowLook(f, { far, state: f.id === selected ? 'on' : state(f), rule: rule(f) })]));
  }

  private build(scale: number): void {
    this.scale = scale;
    this.geoKey = '';
    this.style(...this.styleArgs);
  }

  /** Geometry for the looks (band widths and which flows are drawn at all). */
  private geometry(looks: Map<string, FlowLook>): void {
    const scale = this.scale;
    this.items = [];
    this.owner = [];
    const usable = this.flows.filter((f) => f.points.length >= 2 && !looks.get(f.id)?.hidden);
    const widths = new Map(usable.map((f) => [f.id, flowWidth(flowWeight(f)) * scale * (looks.get(f.id)?.widthK ?? 1)]));
    const offsets = flowOffsets(usable.map((f) => ({ id: f.id, points: f.points, width: widths.get(f.id)!, weight: flowWeight(f) })));
    const band: XZ[] = [], chev: XZ[] = [], pick: XZ[] = [], casing: XZ[] = [];
    usable.forEach((f, i) => {
      const width = widths.get(f.id)!, offset = offsets.get(f.id) ?? [0];
      const b = bandTriangles(f.points, offset, width), c = chevronTriangles(f.points, offset, width, 7 * scale);
      const cs = bandTriangles(f.points, offset, width + 0.45 * scale);
      this.items.push({ flow: f, offset, width, look: looks.get(f.id)!, band: [band.length, b.length], chev: [chev.length, c.length], casing: [casing.length, cs.length] });
      band.push(...b);
      casing.push(...cs);
      chev.push(...c);
      const p = bandTriangles(f.points, offset, width + 1.4 * scale);
      pick.push(...p);
      for (let k = 0; k < p.length / 3; k++) this.owner.push(i);
    });
    const swap = (m: THREE.Mesh, g: THREE.BufferGeometry) => { m.geometry.dispose(); m.geometry = g; };
    swap(this.band, flatGeometry(band, FLOW_Y, new Array(band.length * 4).fill(1)));
    swap(this.chev, flatGeometry(chev, FLOW_Y + 0.02, new Array(chev.length * 4).fill(1)));
    swap(this.casing, flatGeometry(casing, FLOW_Y - 0.01, new Array(casing.length * 4).fill(1)));
    swap(this.pick, flatGeometry(pick, FLOW_Y));
    this.sig = '';
    const hover = this.hoverId;
    this.hoverId = null;
    this.setHover(hover);
  }

  private k<T extends { dispose(): void }>(x: T): T { this.keep.push(x); return x; }

  get count(): number { return this.items.length; }

  /** Colours and visibility: `state` per flow (normal, highlighted, dimmed) and the selected flow (outlined). */
  style(visible: boolean, state: (f: Flow) => FlowState, selected: string | null, rule: (f: Flow) => RuleState = () => 'none'): void {
    this.styleArgs = [visible, state, selected, rule];
    const looks = this.looksFor(state, selected, rule);
    const geoKey = [...looks.values()].map((l) => (l.hidden ? 'h' : l.widthK.toFixed(2))).join(',');
    if (geoKey !== this.geoKey) { this.geoKey = geoKey; this.geometry(looks); }
    const states = this.items.map((it) => state(it.flow));
    const sig = `${visible}|${selected}|${states.join('')}|${this.items.map((it) => it.look.tone + it.look.alpha).join(',')}`;
    if (sig === this.sig) return;
    this.sig = sig;
    this.group.visible = visible && this.items.length > 0;
    const bandC: number[] = [], chevC: number[] = [], caseC: number[] = [];
    const sheath = this.theme.name === 'night' ? 0x0b0e14 : 0x2e2a25;
    const grey = this.theme.name === 'night' ? 0x6c7280 : 0x9a9a94;
    this.items.forEach((it, i) => {
      const st = it.flow.id === selected ? 'on' : states[i];
      const tone = it.look.tone;
      const base = tone === 'forbidden' ? FLOW_FORBIDDEN_COL : tone === 'allowed' ? FLOW_ALLOWED_COL : FLOW_COL[tone];
      const col = st === 'dim' ? mix(base, grey, tone === 'forbidden' ? 0.3 : 0.55) : base;
      const a = it.look.alpha;
      pushColor(bandC, col, a, it.band[1]);
      pushColor(caseC, sheath, st === 'dim' ? a * 0.35 : Math.min(0.85, a * 0.9), it.casing[1]);
      // calm bands far away carry no chevrons (they would be noise)
      pushColor(chevC, mix(col, 0xffffff, 0.78), it.look.widthK < 0.6 ? 0 : st === 'dim' ? 0.2 : 0.95, it.chev[1]);
    });
    (this.band.geometry.getAttribute('color') as THREE.BufferAttribute).copyArray(bandC).needsUpdate = true;
    (this.casing.geometry.getAttribute('color') as THREE.BufferAttribute).copyArray(caseC).needsUpdate = true;
    (this.chev.geometry.getAttribute('color') as THREE.BufferAttribute).copyArray(chevC).needsUpdate = true;
    if (this.outline) { this.group.remove(this.outline); this.outline.geometry.dispose(); this.outline = null; }
    const sel = selected ? this.items.find((it) => it.flow.id === selected) : undefined;
    if (sel && visible) {
      this.outline = new THREE.Mesh(flatGeometry(bandTriangles(sel.flow.points, sel.offset, sel.width + 0.8 * this.scale), FLOW_Y - 0.02), this.outlineMat);
      this.outline.renderOrder = 3;
      this.outline.raycast = () => {};
      this.group.add(this.outline);
    }
  }

  flowOf(hit: THREE.Intersection): Flow | null {
    if (!this.group.visible || hit.object !== this.pick || hit.faceIndex == null) return null;
    return this.items[this.owner[hit.faceIndex]]?.flow ?? null;
  }

  setHover(id: string | null): boolean {
    if (id === this.hoverId) return false;
    this.hoverId = id;
    if (this.hoverMesh) { this.group.remove(this.hoverMesh); this.hoverMesh.geometry.dispose(); this.hoverMesh = null; }
    const it = id ? this.items.find((x) => x.flow.id === id) : undefined;
    if (it) {
      this.hoverMesh = new THREE.Mesh(flatGeometry(bandTriangles(it.flow.points, it.offset, it.width + 0.5 * this.scale), FLOW_Y + 0.04), this.hoverMat);
      this.hoverMesh.renderOrder = 6;
      this.hoverMesh.raycast = () => {};
      this.group.add(this.hoverMesh);
    }
    return true;
  }

  dispose(): void {
    this.setHover(null);
    if (this.outline) this.outline.geometry.dispose();
    for (const m of [this.band, this.chev, this.casing, this.pick]) m.geometry.dispose();
    for (const d of this.keep) d.dispose();
  }
}

function mix(a: number, b: number, t: number): number {
  const ch = (s: number) => Math.round(((a >> s) & 255) * (1 - t) + ((b >> s) & 255) * t);
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}
