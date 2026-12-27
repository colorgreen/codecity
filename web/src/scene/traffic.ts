// The traffic layer ("Ruch"): one band per traffic line along its points, in the direction the data travels, laid on
// the right-hand side of the road, coloured by kind (request blue, response violet, write orange, read teal) and as
// wide as the number of places in the code. One mesh of bands with vertex colours (restyled in place for selection,
// dimming and lineage), an invisible mesh for picking and an outline for the selected line. Carts ride on top
// (scene/carts.ts); the bands carry no moving parts of their own.
import * as THREE from 'three';
import type { Traffic } from '../types';
import type { Theme } from './theme';
import { bandTriangles, flowOffsets } from '../logic/flows';
import { TRAFFIC_STYLE, trafficWidth } from '../logic/traffic';
import type { XZ } from '../logic/polyline';
import { flatGeometry, polygonOffset, pushColor } from './flat';
import { FLOW_Y } from './flows';

export type TrafficState = 'normal' | 'on' | 'dim';

interface Item { t: Traffic; offset: number[]; width: number; band: [number, number] }

export class TrafficLayer {
  group = new THREE.Group();
  pick: THREE.Mesh;
  private band: THREE.Mesh;
  private items: Item[] = [];
  private owner: number[] = [];
  private outline: THREE.Mesh | null = null;
  private outlineMat: THREE.MeshBasicMaterial;
  private keep: { dispose(): void }[] = [];
  private scale = 0;
  private near = new Map<string, number>();
  private sig = '';
  private args: [boolean, (t: Traffic) => TrafficState, string | null] = [false, () => 'normal', null];

  constructor(private traffic: Traffic[], private theme: Theme) {
    this.outlineMat = this.k(new THREE.MeshBasicMaterial({ color: 0xffd21f, transparent: true, opacity: 0.95, depthWrite: false, side: THREE.DoubleSide, ...polygonOffset(-5) }));
    this.band = new THREE.Mesh(new THREE.BufferGeometry(), this.k(new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide, ...polygonOffset(-6) })));
    this.pick = new THREE.Mesh(new THREE.BufferGeometry(), this.k(new THREE.MeshBasicMaterial()));
    this.band.renderOrder = 4;
    this.band.name = 'traffic';
    this.band.raycast = () => {};
    this.pick.visible = false;
    this.group.add(this.band, this.pick);
    this.group.visible = false;
    this.build(1);
    for (const it of this.items) this.near.set(it.t.id, it.offset[0] ?? 0);
  }

  private k<T extends { dispose(): void }>(x: T): T { this.keep.push(x); return x; }

  get count(): number { return this.items.length; }

  /** Bands widen from far away so a line stays a few pixels wide. */
  setDetail(ppm: number): boolean {
    // many lines share the approaches to a bridge: they widen less than the dependency bands so the far view stays legible
    const want = Math.min(3, Math.max(1, 2 / (Math.max(0.05, ppm) * 0.45)));
    const scale = [1, 1.25, 1.6, 2, 2.5, 3].find((x) => x >= want * 0.95) ?? 3;
    if (scale === this.scale) return false;
    this.build(scale);
    return true;
  }

  private build(scale: number): void {
    this.scale = scale;
    this.items = [];
    this.owner = [];
    const usable = this.traffic.filter((t) => t.points.length >= 2);
    const widths = new Map(usable.map((t) => [t.id, trafficWidth(t.count) * scale]));
    const offsets = flowOffsets(usable.map((t) => ({ id: t.id, points: t.points, width: widths.get(t.id)!, weight: t.count })));
    const band: XZ[] = [], pick: XZ[] = [];
    usable.forEach((t, i) => {
      const width = widths.get(t.id)!, offset = offsets.get(t.id) ?? [0];
      const b = bandTriangles(t.points, offset, width);
      this.items.push({ t, offset, width, band: [band.length, b.length] });
      band.push(...b);
      const p = bandTriangles(t.points, offset, width + 1.4 * scale);
      pick.push(...p);
      for (let k = 0; k < p.length / 3; k++) this.owner.push(i);
    });
    const swap = (m: THREE.Mesh, g: THREE.BufferGeometry) => { m.geometry.dispose(); m.geometry = g; };
    swap(this.band, flatGeometry(band, FLOW_Y + 0.01, new Array(band.length * 4).fill(1)));
    swap(this.pick, flatGeometry(pick, FLOW_Y));
    this.sig = '';
    this.style(...this.args);
  }

  /** Visibility, the state of each line (normal, highlighted, dimmed) and the selected line (outlined). */
  style(visible: boolean, state: (t: Traffic) => TrafficState, selected: string | null): void {
    this.args = [visible, state, selected];
    const states = this.items.map((it) => (it.t.id === selected ? 'on' : state(it.t)));
    const sig = `${visible}|${selected}|${states.join('')}`;
    if (sig === this.sig) return;
    this.sig = sig;
    this.group.visible = visible && this.items.length > 0;
    const grey = this.theme.name === 'night' ? 0x6c7280 : 0xa4a49c;
    const c: number[] = [];
    this.items.forEach((it, i) => {
      const base = TRAFFIC_STYLE[it.t.kind].color, st = states[i];
      pushColor(c, st === 'dim' ? mix(base, grey, 0.7) : base, st === 'dim' ? 0.28 : st === 'on' ? 0.95 : 0.78, it.band[1]);
    });
    (this.band.geometry.getAttribute('color') as THREE.BufferAttribute).copyArray(c).needsUpdate = true;
    if (this.outline) { this.group.remove(this.outline); this.outline.geometry.dispose(); this.outline = null; }
    const sel = selected ? this.items.find((it) => it.t.id === selected) : undefined;
    if (sel && visible) {
      this.outline = new THREE.Mesh(flatGeometry(bandTriangles(sel.t.points, sel.offset, sel.width + 0.8 * this.scale), FLOW_Y - 0.02), this.outlineMat);
      this.outline.renderOrder = 3;
      this.outline.raycast = () => {};
      this.group.add(this.outline);
    }
  }

  /** Side offset of a line at close zoom (carts ride on its band there, whatever the current zoom). */
  offsetOf(id: string): number { return this.near.get(id) ?? 0; }

  trafficOf(hit: THREE.Intersection): Traffic | null {
    if (!this.group.visible || hit.object !== this.pick || hit.faceIndex == null) return null;
    return this.items[this.owner[hit.faceIndex]]?.t ?? null;
  }

  dispose(): void {
    if (this.outline) this.outline.geometry.dispose();
    for (const m of [this.band, this.pick]) m.geometry.dispose();
    for (const d of this.keep) d.dispose();
  }
}

function mix(a: number, b: number, t: number): number {
  const ch = (s: number) => Math.round(((a >> s) & 255) * (1 - t) + ((b >> s) & 255) * t);
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}
