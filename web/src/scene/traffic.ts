// The traffic layer ("Ruch"): the traffic lines summed per network segment and kind (logic/bands.ts), ONE band per
// segment and kind (request blue, response violet, write orange, read teal), each direction on its own side of the
// road, all bands of a segment together never wider than the road. From afar this reads as a network whose trunks
// thicken towards the bridges, not as a fan of lines. A selection lights its own bands (colour and brightness, never
// width); the rest is dimmed. One mesh of bands, one of sparse direction marks (vertex colours, restyled in place) and
// an invisible mesh for picking. Carts ride on top (scene/carts.ts) along the lane of their kind (`lanePath`).
import * as THREE from 'three';
import type { Segment, Traffic } from '../types';
import type { Theme } from './theme';
import { bandLine, bandRuns, bandTris, lanePath, laneBands, runChevrons, type Band, type BandItem, type BandNet } from '../logic/bands';
import { TRAFFIC_KINDS, TRAFFIC_STYLE, trafficBandWidth } from '../logic/traffic';
import { roadScale } from '../logic/network';
import { polyLength, type XZ } from '../logic/polyline';
import { flatGeometry, polygonOffset, pushColor } from './flat';
import { FLOW_Y } from './flows';

export type TrafficState = 'normal' | 'on' | 'dim';

/** Bands of the traffic for a road scale: what the layer draws, and what the width test checks. */
export function trafficBands(traffic: Traffic[], net: BandNet, roadWidth: (s: Segment) => number, scale: number): Band[] {
  const items: BandItem[] = traffic.filter((t) => t.points.length >= 2 || t.segments.length).map((t) => ({ id: t.id, kind: t.kind, weight: t.count, segments: t.segments, points: t.points }));
  return laneBands(items, net, { order: TRAFFIC_KINDS, roadWidth, want: (w) => trafficBandWidth(w) * scale });
}

export class TrafficLayer {
  group = new THREE.Group();
  pick: THREE.Mesh;
  private band: THREE.Mesh;
  private marks: THREE.Mesh;
  private bands: Band[] = [];
  private tris: [number, number][] = [];
  private markTris: { n: number; band: number }[] = [];
  private owner: number[] = [];
  private lanes = new Map<string, XZ[]>();
  private byId: Map<string, Traffic>;
  private keep: { dispose(): void }[] = [];
  private scale = 0;
  private sig = '';
  private args: [boolean, (t: Traffic) => TrafficState, string | null] = [false, () => 'normal', null];
  /** ids of the lines the selection is about (for picking: a click on a shared band picks one of them first) */
  private on = new Set<string>();

  constructor(private traffic: Traffic[], private theme: Theme, private net: BandNet, private roadWidth: (s: Segment, scale: number) => number) {
    this.byId = new Map(traffic.map((t) => [t.id, t]));
    const mat = (f: number) => this.k(new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide, ...polygonOffset(f) }));
    this.band = new THREE.Mesh(new THREE.BufferGeometry(), mat(-6));
    this.marks = new THREE.Mesh(new THREE.BufferGeometry(), mat(-7));
    this.pick = new THREE.Mesh(new THREE.BufferGeometry(), this.k(new THREE.MeshBasicMaterial()));
    this.band.renderOrder = 4;
    this.marks.renderOrder = 5;
    this.band.name = 'traffic';
    this.marks.name = 'traffic-marks';
    this.band.raycast = () => {};
    this.marks.raycast = () => {};
    this.pick.visible = false;
    this.group.add(this.band, this.marks, this.pick);
    this.group.visible = false;
    this.build(1);
  }

  private k<T extends { dispose(): void }>(x: T): T { this.keep.push(x); return x; }

  get count(): number { return this.bands.length; }
  /** the bands as drawn now (for tests and checks) */
  get drawn(): readonly Band[] { return this.bands; }

  /** From far away the roads are drawn wider (logic/network.ts roadScale) and the bands with them. */
  setDetail(ppm: number): boolean {
    const scale = roadScale(ppm);
    if (scale === this.scale) return false;
    this.build(scale);
    return true;
  }

  private build(scale: number): void {
    this.scale = scale;
    this.bands = trafficBands(this.traffic, this.net, (s) => this.roadWidth(s, scale), scale);
    const tris: XZ[] = [], pick: XZ[] = [], marks: XZ[] = [];
    this.tris = [];
    this.markTris = [];
    this.owner = [];
    this.bands.forEach((b, i) => {
      const t = bandTris(b, this.net);
      this.tris.push([tris.length, t.length]);
      tris.push(...t);
      // picking: at least ~1.6 m wide (times the scale), centred on the band
      const p = bandTris({ ...b, width: Math.max(b.width, 1.6 * scale) }, this.net);
      pick.push(...p);
      for (let k = 0; k < p.length / 3; k++) this.owner.push(i);
    });
    // direction marks: close up a bold chevron every few band widths, so the way the data goes reads at a glance;
    // from afar one every 45 m of a run (the sides of the road already tell the direction there)
    const index = new Map(this.bands.map((b, i) => [b.key, i]));
    for (const r of bandRuns(this.bands, this.net)) {
      const m = scale === 1 ? runChevrons(r.line, r.width, Math.max(5, r.width * 5), Math.max(3, r.width * 2.5), 0.6)
        : runChevrons(r.line, r.width, 45 * scale, 14 * scale);
      // a run's marks take the style of its first band
      this.markTris.push({ n: m.length, band: index.get(r.bands[0].key)! });
      marks.push(...m);
    }
    const swap = (m: THREE.Mesh, g: THREE.BufferGeometry) => { m.geometry.dispose(); m.geometry = g; };
    swap(this.band, flatGeometry(tris, FLOW_Y + 0.01, new Array(tris.length * 4).fill(1)));
    swap(this.marks, flatGeometry(marks, FLOW_Y + 0.03, new Array(marks.length * 4).fill(1)));
    swap(this.pick, flatGeometry(pick, FLOW_Y));
    // the lane of every line, for its carts
    const map = new Map(this.bands.map((b) => [b.key, b]));
    this.lanes.clear();
    for (const t of this.traffic) this.lanes.set(t.id, lanePath({ id: t.id, kind: t.kind, weight: t.count, segments: t.segments, points: t.points }, map, this.net));
    this.sig = '';
    this.style(...this.args);
  }

  /** Visibility, the state of each line (normal, highlighted, dimmed) and the selected line. A band is lit when a line it carries is. */
  style(visible: boolean, state: (t: Traffic) => TrafficState, selected: string | null): void {
    this.args = [visible, state, selected];
    const lineState = new Map<string, TrafficState>();
    for (const t of this.traffic) lineState.set(t.id, t.id === selected ? 'on' : state(t));
    this.on = new Set([...lineState].filter(([, s]) => s === 'on').map(([id]) => id));
    const states = this.bands.map((b) => {
      let any: TrafficState = 'dim';
      for (const id of b.ids) { const s = lineState.get(id) ?? 'normal'; if (s === 'on') return 'on'; if (s === 'normal') any = 'normal'; }
      return any;
    });
    const sig = `${visible}|${this.scale}|${states.join('')}`;
    if (sig === this.sig) return;
    this.sig = sig;
    this.group.visible = visible && this.bands.length > 0;
    const grey = this.theme.name === 'night' ? 0x6c7280 : 0xa4a49c;
    const c: number[] = [], m: number[] = [];
    this.bands.forEach((b, i) => {
      const base = TRAFFIC_STYLE[b.kind as Traffic['kind']].color, st = states[i];
      const col = st === 'dim' ? mix(base, grey, 0.7) : st === 'on' ? mix(base, 0xffffff, 0.12) : base;
      pushColor(c, col, st === 'dim' ? 0.22 : st === 'on' ? 1 : 0.88, this.tris[i][1]);
    });
    for (const r of this.markTris) {
      const st = states[r.band];
      pushColor(m, 0xffffff, st === 'dim' ? 0 : st === 'on' ? 1 : this.scale === 1 ? 0.85 : 0.7, r.n);
    }
    (this.band.geometry.getAttribute('color') as THREE.BufferAttribute).copyArray(c).needsUpdate = true;
    if (m.length) (this.marks.geometry.getAttribute('color') as THREE.BufferAttribute).copyArray(m).needsUpdate = true;
  }

  /**
   * Where the data of one kind enters a segment and the way it travels there (the busier direction when both ride it):
   * a point a little in from its entry end, on the band's centre line, and the unit direction of travel.
   */
  entry(segId: string, kind: Traffic['kind']): { at: XZ; dir: XZ } | null {
    const b = this.bands.filter((x) => x.seg === segId && x.kind === kind).sort((x, y) => y.weight - x.weight)[0];
    if (!b) return null;
    const line = bandLine(b, this.net);
    if (line.length < 2) return null;
    const total = polyLength(line);
    let left = Math.min(total * 0.14, 6);
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], c = line[i], l = Math.hypot(c[0] - a[0], c[1] - a[1]);
      if (l <= 0) continue;
      if (l >= left) return { at: [a[0] + ((c[0] - a[0]) * left) / l, a[1] + ((c[1] - a[1]) * left) / l], dir: [(c[0] - a[0]) / l, (c[1] - a[1]) / l] };
      left -= l;
    }
    return null;
  }

  /** The path the carts of a line drive: its own lane on each segment, on its side of the road. */
  laneOf(id: string): XZ[] | null { return this.lanes.get(id) ?? null; }
  get roadScale(): number { return this.scale; }

  /** The line under a click: of the lines a band carries, one the selection is about, else the busiest. */
  trafficOf(hit: THREE.Intersection): Traffic | null {
    if (!this.group.visible || hit.object !== this.pick || hit.faceIndex == null) return null;
    const b = this.bands[this.owner[hit.faceIndex]];
    if (!b) return null;
    const lines = b.ids.map((id) => this.byId.get(id)).filter((t): t is Traffic => !!t);
    const pool = lines.some((t) => this.on.has(t.id)) ? lines.filter((t) => this.on.has(t.id)) : lines;
    return pool.sort((x, y) => y.count - x.count || (x.id < y.id ? -1 : 1))[0] ?? null;
  }

  dispose(): void {
    for (const m of [this.band, this.marks, this.pick]) m.geometry.dispose();
    for (const d of this.keep) d.dispose();
  }
}

function mix(a: number, b: number, t: number): number {
  const ch = (s: number) => Math.round(((a >> s) & 255) * (1 - t) + ((b >> s) & 255) * t);
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}
