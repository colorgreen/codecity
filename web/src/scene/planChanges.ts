// What a PR changes in the plan, on the map (a turn): every new, removed or changed dependency and every new use of
// a resource, summed per network segment, status and direction (logic/bands.ts) into ONE band per segment and status
// (green new, red removed and dashed, blue changed), together never wider than the road under them. A flagged one (a
// cycle, a forbidden direction, a bypass) has a red casing round its core, inside its own width; the warning's text
// stands as a map sign (app/sceneSync.ts). Small direction marks along runs. One mesh of casings, one of cores and one
// of marks.
import * as THREE from 'three';
import type { Segment } from '../types';
import { bandLine, bandRuns, bandTris, laneBands, runChevrons, type Band, type BandItem, type BandNet } from '../logic/bands';
import { planColor, type PlanLine } from '../logic/planChanges';
import { roadScale } from '../logic/network';
import { dashes, type XZ } from '../logic/polyline';
import type { PlanStatus } from '../types';
import { flatGeometry, polygonOffset, pushColor } from './flat';
import { FLOW_Y } from './flows';

export const PLAN_WARN_COL = 0xd8362f;
export const PLAN_FORBIDDEN_COL = 0x5c070c;
const STATUS_ORDER: PlanStatus[] = ['added', 'modified', 'removed'];

/** Bands of a PR's plan changes: each wants the whole road, so its bands fill the road and stay inside it. */
export function planChangeBands(lines: PlanLine[], net: BandNet, roadWidth: (s: Segment) => number): Band[] {
  const items: BandItem[] = lines.flatMap((l) => [l, ...(l.tails ?? [])].map((p) => ({ id: l.key, kind: l.status, weight: 1, segments: p.segments, points: p.points })));
  return laneBands(items, net, { order: STATUS_ORDER, roadWidth, want: (_w, _k, s) => roadWidth(s), solo: true });
}

export class PlanChangeLayer {
  group = new THREE.Group();
  private casing: THREE.Mesh;
  private core: THREE.Mesh;
  private marks: THREE.Mesh;
  private keep: { dispose(): void }[] = [];
  private lines: PlanLine[] = [];
  private focus: string | null = null;
  private quiet = false;
  private scale = 1;
  private key = '';
  private bands: Band[] = [];

  private net: BandNet;

  constructor(private base: BandNet, private roadWidth: (s: Segment, scale: number) => number) {
    this.net = base;
    const mat = (f: number) => this.k(new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide, ...polygonOffset(f) }));
    this.casing = new THREE.Mesh(new THREE.BufferGeometry(), mat(-10));
    this.core = new THREE.Mesh(new THREE.BufferGeometry(), mat(-11));
    this.marks = new THREE.Mesh(new THREE.BufferGeometry(), mat(-12));
    [this.casing, this.core, this.marks].forEach((m, i) => { m.renderOrder = 9 + i; m.raycast = () => {}; this.group.add(m); });
    this.group.name = 'plan-changes';
  }

  private k<T extends { dispose(): void }>(x: T): T { this.keep.push(x); return x; }

  get drawn(): readonly Band[] { return this.bands; }

  /**
   * Show these lines (empty clears); `focus` is the key of a line picked from the card (it stays bright). `quiet`: the
   * selection's own streets are drawn on the same roads, so the lines step back under them. `net`: the network the
   * lines ride when it is not today's (ghosts with their drives).
   */
  set(lines: PlanLine[], focus: string | null, quiet = false, net: BandNet = this.base): void {
    const key = lines.map((l) => `${l.key}:${l.status}:${l.warn}:${l.forbidden ?? ''}:${l.points.length}:${(l.tails ?? []).map((t) => t.segments.join()).join(';')}`).join('|') + '#' + focus + '#' + quiet;
    if (key === this.key) return;
    this.key = key;
    this.lines = lines;
    this.focus = focus;
    this.quiet = quiet;
    this.net = net;
    // under the streets of a selection (scene/streets.ts, 6 to 9), else over them
    [this.casing, this.core, this.marks].forEach((m, i) => { m.renderOrder = quiet ? 5 + i * 0.1 : 9 + i; });
    this.build();
  }

  /** From far away the roads are drawn wider (roadScale) and the bands with them; true when rebuilt. */
  setDetail(ppm: number): boolean {
    const scale = roadScale(ppm);
    if (scale === this.scale) return false;
    this.scale = scale;
    if (this.lines.length) this.build();
    return true;
  }

  private build(): void {
    const s = this.scale;
    this.bands = planChangeBands(this.lines, this.net, (seg) => this.roadWidth(seg, s));
    const byKey = new Map(this.lines.map((l) => [l.key, l]));
    const casing: XZ[] = [], core: XZ[] = [], marks: XZ[] = [];
    const cC: number[] = [], kC: number[] = [], mC: number[] = [];
    const dimOf = (b: Band) => (this.focus ? !b.ids.includes(this.focus) : this.quiet);
    for (const b of this.bands) {
      const ls = b.ids.map((id) => byKey.get(id)).filter((l): l is PlanLine => !!l);
      const warn = ls.some((l) => l.warn), forbidden = ls.some((l) => l.forbidden);
      const dim = dimOf(b);
      const c = bandTris(b, this.net);
      casing.push(...c);
      pushColor(cC, forbidden ? PLAN_FORBIDDEN_COL : warn ? PLAN_WARN_COL : 0x1f1c19, dim ? 0.2 : 0.92, c.length);
      // the core: inside the casing (a flagged band shows more of its red casing)
      const inset = warn ? 0.26 : 0.16;
      const k = b.kind === 'removed'
        ? dashes(bandLine(b, this.net), 2.6 * s, 1.6 * s, b.width * (1 - 2 * inset))
        : bandTris(b, this.net, inset, 1 - inset);
      core.push(...k);
      pushColor(kC, planColor(b.kind as PlanStatus), dim ? 0.3 : 1, k.length);
    }
    const index = new Map(this.bands.map((b) => [b.key, b]));
    for (const r of bandRuns(this.bands, this.net)) {
      const b = index.get(r.bands[0].key)!;
      if (r.width < 0.25) continue;
      const m = runChevrons(r.line, r.width * 0.5, 22 * s, 8 * s);
      marks.push(...m);
      pushColor(mC, 0xffffff, dimOf(b) ? 0.2 : 0.95, m.length);
    }
    const swap = (m: THREE.Mesh, tris: XZ[], c: number[], y: number) => {
      m.geometry.dispose();
      m.geometry = flatGeometry(tris, y, c);
      m.visible = tris.length > 0;
    };
    swap(this.casing, casing, cC, FLOW_Y + 0.04);
    swap(this.core, core, kC, FLOW_Y + 0.05);
    swap(this.marks, marks, mC, FLOW_Y + 0.06);
  }

  dispose(): void {
    for (const m of [this.casing, this.core, this.marks]) m.geometry.dispose();
    for (const d of this.keep) d.dispose();
  }
}
