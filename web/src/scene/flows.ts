// The dependency layer ("Zależności", the plan): flows (and the resource uses shown for a selection) summed per network
// segment and direction (logic/bands.ts), ONE conduit per segment and direction, from the dependent estate to the one
// it depends on, never wider than the road under it. A conduit is a coloured core in a dark casing; where flagged
// flows (a cycle, a mutual or upward import, a forbidden direction) share it with clean ones, the core carries a
// stripe in the flag colour on its outer side, as wide as their share (at least a third), so one bad flow does not
// paint a whole trunk red and is still not lost. Small direction marks along runs. Inside a selected estate the lanes
// get only a thin line. A selection is told by brightness, never by width. One mesh of casings, one of cores and one
// of marks (vertex colours), an invisible mesh for picking and a hover overlay.
import * as THREE from 'three';
import type { Flow, Rect, Resource, ResourceLink, Segment } from '../types';
import type { Theme } from './theme';
import { FLOW_ALLOWED_COL, FLOW_COL, FLOW_FORBIDDEN_COL, FLOW_MIN_FAR, flowTone, flowWeight, type FlowTone } from '../logic/flows';
import { bandRuns, bandTris, laneBands, runChevrons, type Band, type BandItem, type BandNet } from '../logic/bands';
import { LINK_COL } from '../logic/resources';
import type { RuleState } from '../logic/plan';
import { roadScale } from '../logic/network';
import type { XZ } from '../logic/polyline';
import { flatGeometry, polygonOffset, pushColor } from './flat';
import { ROAD_Y } from './network';

export const FLOW_Y = ROAD_Y + 0.08;
export type FlowState = 'normal' | 'on' | 'dim';
/** From this road scale on (zoomed far out) clean flows calm down (translucent, the smallest left out). */
export const FAR_SCALE = 1.6;
/** Plan kinds: dependencies between estates first, uses of a resource beside them. */
export const PLAN_KINDS = ['dep', 'use'] as const;
/** Width a dependency band wants for its summed imports and calls (the road cap has the last word). */
export const depBandWidth = (weight: number): number => 0.25 + 0.24 * Math.log2(1 + Math.max(0, weight));
/** A resource use's weight: its reads, writes and using buildings. */
export const linkWeight = (l: Pick<ResourceLink, 'reads' | 'writes' | 'buildings'>): number => l.reads + l.writes + l.buildings;
/** Is a segment a lane or drive inside an estate (the selected one gets only thin lines)? */
export function insideRect(s: Segment, pts: XZ[], r: Rect | null): boolean {
  if (!r || (s.level !== 'lane' && s.level !== 'drive')) return false;
  const m = pts[Math.floor(pts.length / 2)] ?? pts[0];
  return !!m && m[0] >= r.x && m[0] <= r.x + r.w && m[1] >= r.z && m[1] <= r.z + r.d;
}
/** The part of the road a band may cover inside the selected estate: a thin line. */
export const THIN_FILL = 0.3;

export interface PlanLinkItem { resource: Resource; link: ResourceLink }

/** The band items of the plan: flows (as given) and resource uses (towards the resource, which is what they depend on). */
export function planItems(flows: Flow[], links: PlanLinkItem[]): BandItem[] {
  return [
    ...flows.filter((f) => f.points.length >= 2 || f.segments.length).map((f) => ({ id: f.id, kind: 'dep', weight: flowWeight(f), segments: f.segments, points: f.points })),
    ...links.filter((l) => l.link.points.length >= 2).map((l) => ({ id: linkId(l), kind: 'use', weight: linkWeight(l.link),
      segments: [...l.link.segments].reverse(), points: [...l.link.points].reverse() })),
  ];
}
export const linkId = (l: PlanLinkItem): string => `ln:${l.resource.id}|${l.link.areaId}`;

/** Bands of the plan for a road scale (what the layer draws, and what the width test checks). */
export function planBands(items: BandItem[], net: BandNet, roadWidth: (s: Segment) => number, scale: number, inside: Rect | null = null): Band[] {
  return laneBands(items, net, { order: PLAN_KINDS, roadWidth, want: (w, kind) => (kind === 'use' ? depBandWidth(w) * 0.9 : depBandWidth(w)) * scale,
    fill: inside ? (s) => (insideRect(s, net.pts(s), inside) ? THIN_FILL : 0.9) : undefined });
}

type Tone = FlowTone | 'forbidden' | 'allowed';
const TONE_RANK: Record<Tone, number> = { forbidden: 4, bad: 3, warn: 2, allowed: 1, clean: 0 };

export class FlowLayer {
  group = new THREE.Group();
  pick: THREE.Mesh;
  private band: THREE.Mesh;
  private chev: THREE.Mesh;
  private casing: THREE.Mesh;
  private bands: Band[] = [];
  private owner: number[] = [];
  private hoverMesh: THREE.Mesh | null = null;
  private hoverMat: THREE.MeshBasicMaterial;
  private hoverId: string | null = null;
  private sig = '';
  private keep: { dispose(): void }[] = [];
  private byId: Map<string, Flow>;
  private scale = 0;
  private on = new Set<string>();
  private styleArgs: [boolean, (f: Flow) => FlowState, string | null, (f: Flow) => RuleState, PlanLinkItem[], Rect | null] = [true, () => 'normal', null, () => 'none', [], null];

  constructor(private flows: Flow[], private theme: Theme, private net: BandNet, private roadWidth: (s: Segment, scale: number) => number) {
    this.byId = new Map(flows.map((f) => [f.id, f]));
    this.hoverMat = this.k(new THREE.MeshBasicMaterial({ color: 0xfff3c4, transparent: true, opacity: 0.6, depthWrite: false, side: THREE.DoubleSide, ...polygonOffset(-8) }));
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
    this.scale = 1;
  }

  private k<T extends { dispose(): void }>(x: T): T { this.keep.push(x); return x; }

  /** From far away the roads are drawn wider (logic/network.ts roadScale) and the conduits with them. */
  setDetail(ppm: number): boolean {
    const scale = roadScale(ppm);
    if (scale === this.scale) return false;
    this.scale = scale;
    this.sig = '';
    this.style(...this.styleArgs);
    return true;
  }

  get far(): boolean { return this.scale >= FAR_SCALE; }
  get count(): number { return this.bands.length; }
  get drawn(): readonly Band[] { return this.bands; }

  /**
   * What is drawn: the flows when `visible`, the resource uses in `links` (a selected resource or estate) in any case;
   * `state` per flow (normal, highlighted, dimmed), the selected flow, the owner's rule per flow and the selected
   * estate (`inside`: its lanes get thin lines).
   */
  style(visible: boolean, state: (f: Flow) => FlowState, selected: string | null, rule: (f: Flow) => RuleState = () => 'none',
    links: PlanLinkItem[] = [], inside: Rect | null = null): void {
    this.styleArgs = [visible, state, selected, rule, links, inside];
    const far = this.far;
    const shown = visible ? this.flows.filter((f) => !(far && rule(f) !== 'forbidden' && calmTone(f, rule(f)) && flowWeight(f) < FLOW_MIN_FAR && state(f) !== 'on' && f.id !== selected)) : [];
    const flowState = new Map<string, FlowState>(shown.map((f) => [f.id, f.id === selected ? 'on' : state(f)]));
    const ruleOf = new Map<string, RuleState>(shown.map((f) => [f.id, rule(f)]));
    const sig = [visible, this.scale, selected, inside ? `${inside.x},${inside.z}` : '', links.map(linkId).join(','),
      shown.map((f) => f.id + flowState.get(f.id) + ruleOf.get(f.id)).join(',')].join('|');
    if (sig === this.sig) return;
    this.sig = sig;
    this.on = new Set([...flowState].filter(([, s]) => s === 'on').map(([id]) => id));
    const items = planItems(shown, links);
    const scale = this.scale;
    this.bands = planBands(items, this.net, (s) => this.roadWidth(s, scale), scale, inside);
    const linkBy = new Map(links.map((l) => [linkId(l), l]));
    const sheath = this.theme.name === 'night' ? 0x0b0e14 : 0x2e2a25;
    const grey = this.theme.name === 'night' ? 0x6c7280 : 0x9a9a94;
    const band: XZ[] = [], casing: XZ[] = [], chev: XZ[] = [], pick: XZ[] = [];
    const bandC: number[] = [], caseC: number[] = [], chevC: number[] = [];
    this.owner = [];
    const bandState: FlowState[] = [];
    const bandAlpha: number[] = [];
    this.bands.forEach((b, i) => {
      // who rides it: flows (with their tone under the owner's rules) or resource uses
      let st: FlowState = 'dim', worst: Tone = 'clean', flagged = 0, total = 0, calmAllowed = true, anyCalm = false;
      let useCol: number | null = null;
      for (const id of b.ids) {
        const f = this.byId.get(id);
        if (f) {
          const s = flowState.get(id) ?? 'normal';
          if (s === 'on') st = 'on'; else if (s === 'normal' && st !== 'on') st = 'normal';
          const t = toneOf(f, ruleOf.get(id) ?? 'none'), w = flowWeight(f);
          total += w;
          if (t === 'clean' || t === 'allowed') { anyCalm = true; if (t === 'clean') calmAllowed = false; } else flagged += w;
          if (TONE_RANK[t] > TONE_RANK[worst]) worst = t;
        } else {
          const l = linkBy.get(id);
          if (l) { st = 'on'; useCol = l.link.flags.includes('bypass') ? LINK_COL.bypass : (useCol ?? LINK_COL.plain); }
        }
      }
      bandState.push(st);
      const dim = st === 'dim', calm = worst === 'clean' || worst === 'allowed';
      const alpha = st === 'on' ? 1 : dim ? (worst === 'forbidden' ? 0.5 : 0.24) : calm ? (this.far ? 0.5 : 0.85) : 0.95;
      bandAlpha.push(alpha);
      const tint = (c: number) => (dim ? mix(c, grey, worst === 'forbidden' ? 0.3 : 0.6) : st === 'on' ? mix(c, 0xffffff, 0.1) : c);
      const cs = bandTris(b, this.net);
      casing.push(...cs);
      pushColor(caseC, sheath, dim ? alpha * 0.4 : Math.min(0.85, alpha * 0.9), cs.length);
      const inner = (from: number, to: number, col: number) => { const t = bandTris(b, this.net, from, to); band.push(...t); pushColor(bandC, tint(col), alpha, t.length); };
      const [lo, hi] = b.width < 0.5 ? [0.08, 0.92] : [0.16, 0.84];
      if (b.kind === 'use') inner(lo, hi, useCol ?? LINK_COL.plain);
      else {
        const flagCol = worst === 'forbidden' ? FLOW_FORBIDDEN_COL : worst === 'clean' || worst === 'allowed' ? 0 : FLOW_COL[worst];
        const calmCol = anyCalm && calmAllowed ? FLOW_ALLOWED_COL : FLOW_COL.clean;
        if (calm) inner(lo, hi, calmCol);
        else if (!anyCalm) inner(lo, hi, flagCol);
        else {
          // flagged flows share the conduit with clean ones: a stripe on the outer side, as wide as their share (at least a third)
          const share = Math.max(1 / 3, Math.min(1, flagged / Math.max(1, total)));
          const cut = hi - (hi - lo) * share;
          inner(lo, cut, calmCol);
          inner(cut, hi, flagCol);
        }
      }
      if (b.ids.some((id) => this.byId.has(id))) {
        const p = bandTris({ ...b, width: Math.max(b.width, 1.6 * scale) }, this.net);
        pick.push(...p);
        for (let k = 0; k < p.length / 3; k++) this.owner.push(i);
      }
    });
    // direction marks along runs: every 30 m, none on calm conduits from far away or on dimmed ones
    const index = new Map(this.bands.map((b, i) => [b.key, i]));
    for (const r of bandRuns(this.bands, this.net)) {
      const i = index.get(r.bands[0].key)!;
      if (bandState[i] === 'dim' || r.width < 0.2) continue;
      const m = runChevrons(r.line, r.width * 0.68, 30 * scale, 10 * scale);
      chev.push(...m);
      pushColor(chevC, 0xffffff, Math.min(0.95, bandAlpha[i] + 0.05), m.length);
    }
    const swap = (m: THREE.Mesh, g: THREE.BufferGeometry) => { m.geometry.dispose(); m.geometry = g; };
    swap(this.band, flatGeometry(band, FLOW_Y, bandC));
    swap(this.chev, flatGeometry(chev, FLOW_Y + 0.02, chevC));
    swap(this.casing, flatGeometry(casing, FLOW_Y - 0.01, caseC));
    swap(this.pick, flatGeometry(pick, FLOW_Y));
    this.group.visible = this.bands.length > 0;
    const hover = this.hoverId;
    this.hoverId = null;
    this.setHover(hover);
  }

  /** The flow under a click: of the flows a conduit carries, one the selection is about, else a flagged one, else the busiest. */
  flowOf(hit: THREE.Intersection): Flow | null {
    if (!this.group.visible || hit.object !== this.pick || hit.faceIndex == null) return null;
    const b = this.bands[this.owner[hit.faceIndex]];
    if (!b) return null;
    const list = b.ids.map((id) => this.byId.get(id)).filter((f): f is Flow => !!f);
    const pool = list.some((f) => this.on.has(f.id)) ? list.filter((f) => this.on.has(f.id)) : list;
    return pool.sort((x, y) => y.flags.length - x.flags.length || flowWeight(y) - flowWeight(x) || (x.id < y.id ? -1 : 1))[0] ?? null;
  }

  /** Hover: the conduits of one flow light up pale (at their own width). */
  setHover(id: string | null): boolean {
    if (id === this.hoverId) return false;
    this.hoverId = id;
    if (this.hoverMesh) { this.group.remove(this.hoverMesh); this.hoverMesh.geometry.dispose(); this.hoverMesh = null; }
    const tris: XZ[] = [];
    if (id) for (const b of this.bands) if (b.ids.includes(id)) tris.push(...bandTris(b, this.net));
    if (tris.length) {
      this.hoverMesh = new THREE.Mesh(flatGeometry(tris, FLOW_Y + 0.04), this.hoverMat);
      this.hoverMesh.renderOrder = 6;
      this.hoverMesh.raycast = () => {};
      this.group.add(this.hoverMesh);
    }
    return true;
  }

  dispose(): void {
    this.setHover(null);
    for (const m of [this.band, this.chev, this.casing, this.pick]) m.geometry.dispose();
    for (const d of this.keep) d.dispose();
  }
}

function toneOf(f: Flow, rule: RuleState): Tone {
  if (rule === 'forbidden') return 'forbidden';
  if (rule === 'allowed' && f.flags.length) return 'allowed';
  return flowTone(f.flags);
}
const calmTone = (f: Flow, rule: RuleState) => { const t = toneOf(f, rule); return t === 'clean' || t === 'allowed'; };

function mix(a: number, b: number, t: number): number {
  const ch = (s: number) => Math.round(((a >> s) & 255) * (1 - t) + ((b >> s) & 255) * t);
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}
