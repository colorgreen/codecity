// Abstractions on the map (docs/contract.md "Abstractions"), in three styles the owner compares ("Sterowanie"):
// "Brama" (a port): a gatehouse in a short wall on its estate's border, on the side of its users, with a path to the
// building; "Krzyż targowy" (a strategy): a paved square with a market cross at the building, its implementations
// on stall plots framed by a quiet kerb; "Szkic" (a base): the building as a translucent blueprint with outlined edges
// (its solid model is hidden). The "implementuje" links show only for a selected building: they run along the roads,
// door to door, with a hollow, UML-like arrowhead at the abstraction (an arc where no road connects the two). A
// handful of draw calls: one merged mesh for the squares, crosses, plots and wall stubs, one instanced mesh of
// gatehouses, one of lines, two of the blueprints, one of the selection's links. The fine parts show from mid zoom, as
// walls do.
import * as THREE from 'three';
import type { Area, Building, Network } from '../types';
import type { Theme } from './theme';
import { ModelBuilder, modelGeometry } from './models';
import { buildingMatrix, LOD_PPM } from './buildings';
import { gatehouseGeometry, WALL, WALL_LOD, type SealedWall } from './walls';
import { plotTop } from './areas';
import { TILE_H } from './levels';
import { houseRect } from '../logic/kinds';
import { ribbonEdges, type XZ } from '../logic/polyline';
import { AbsIndex, gateSpot, hollowHead, IMPL_COL, implArc, implPaths, styleColor, styleFor, trimEnd, type AbsStyleSetting, type ImplLink } from '../logic/abstractions';
const STUB = 3.2;
/** How far (metres) an "implementuje" link keeps off the middle of its road, to the left of travel. */
const ROAD_SIDE = 0.35;

export interface Line { points: XZ[]; color: number; width: number; dash?: boolean }

/** Ground lines that keep about `minPx` pixels on screen whatever the zoom (the shader widens them with distance). */
export function screenLines(lines: Line[], y: number, opts: { min: number; k: number; depthTest: boolean; opacity: number }): THREE.Mesh | null {
  const pos: number[] = [], off: number[] = [], col: number[] = [];
  const c = new THREE.Color();
  for (const l of lines) {
    if (l.points.length < 2) continue;
    c.setHex(l.color);
    const runs = l.dash ? dashed(l.points, 2.2, 1.6) : [l.points];
    for (const pts of runs) {
      const { left, right } = ribbonEdges(pts, 2);
      for (let i = 1; i < pts.length && i < left.length; i++) {
        const n0 = [(right[i - 1][0] - left[i - 1][0]) / 2, (right[i - 1][1] - left[i - 1][1]) / 2], n1 = [(right[i][0] - left[i][0]) / 2, (right[i][1] - left[i][1]) / 2];
        const a = pts[i - 1], b = pts[i], w = l.width;
        pos.push(a[0], y, a[1], b[0], y, b[1], b[0], y, b[1], a[0], y, a[1], b[0], y, b[1], a[0], y, a[1]);
        off.push(-n0[0] * w, -n0[1] * w, -n1[0] * w, -n1[1] * w, n1[0] * w, n1[1] * w, -n0[0] * w, -n0[1] * w, n1[0] * w, n1[1] * w, n0[0] * w, n0[1] * w);
        for (let k = 0; k < 6; k++) col.push(c.r, c.g, c.b);
      }
    }
  }
  if (!pos.length) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('offset', new THREE.Float32BufferAttribute(off, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.computeBoundingSphere();
  if (g.boundingSphere) g.boundingSphere.radius += 30;
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthTest: opts.depthTest, depthWrite: false, side: THREE.DoubleSide,
    uniforms: { opacity: { value: opts.opacity } },
    vertexShader: `attribute vec2 offset; attribute vec3 color; varying vec3 vC;
      void main() {
        vC = color;
        vec4 c = modelMatrix * vec4(position, 1.0);
        float dist = length((viewMatrix * c).xyz);
        float hw = max(${opts.min.toFixed(3)}, dist * ${opts.k.toFixed(5)});
        gl_Position = projectionMatrix * viewMatrix * vec4(c.x + offset.x * hw, c.y, c.z + offset.y * hw, 1.0);
      }`,
    fragmentShader: `uniform float opacity; varying vec3 vC;
      void main() { gl_FragColor = vec4(vC, opacity);
#include <colorspace_fragment>
      }`,
  });
  const m = new THREE.Mesh(g, mat);
  m.raycast = () => {};
  return m;
}

function dashed(points: XZ[], dash: number, gap: number): XZ[][] {
  const out: XZ[][] = [];
  let cur: XZ[] = [points[0]], on = true, left = dash;
  for (let i = 1; i < points.length; i++) {
    let a = points[i - 1];
    const b = points[i];
    let s = Math.hypot(b[0] - a[0], b[1] - a[1]);
    while (s > left) {
      const f = left / s, p: XZ = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
      if (on) { cur.push(p); out.push(cur); } else cur = [p];
      on = !on; s -= left; a = p; left = on ? dash : gap;
      if (on) cur = [p];
    }
    left -= s;
    if (on) cur.push(b);
  }
  if (on && cur.length > 1) out.push(cur);
  return out;
}

const centre = (b: Building): XZ => { const h = houseRect(b); return [h.x + h.w / 2, h.z + h.d / 2]; };

export class AbstractionLayer {
  group = new THREE.Group();
  /** pickable blueprints (a hit names a building through `ownerOf`) */
  meshes: THREE.Mesh[] = [];
  /** building indices drawn as a blueprint (their solid models are hidden) */
  hidden = new Set<number>();
  private detail: THREE.Object3D[] = [];
  private edges: THREE.LineSegments | null = null;
  private fillOwner: number[] = [];
  private keep: { dispose(): void }[] = [];
  private links: THREE.Mesh | null = null;
  private linkKey = '';
  private mid = true;
  private far = false;

  constructor(private buildings: readonly Building[], areas: readonly Area[], walls: readonly SealedWall[], public ix: AbsIndex, public setting: AbsStyleSetting, private theme: Theme) {
    const bIndex = new Map(buildings.map((b, i) => [b.id, i]));
    const areaById = new Map(areas.map((a) => [a.id, a]));
    const wallOf = new Map(walls.map((w) => [w.areaId, w]));
    const decor = new ModelBuilder();
    const gates: THREE.Matrix4[] = [];
    const lines: Line[] = [];
    const blue: number[] = [];
    for (const [bid, list] of ix.at) {
      const a = list[0], bi = bIndex.get(bid);
      if (bi === undefined) continue;
      const b = buildings[bi], style = styleFor(a.role, setting), col = styleColor(a, style), h = houseRect(b), [cx, cz] = centre(b);
      if (style === 'szkic') { this.hidden.add(bi); blue.push(bi); continue; }
      if (style === 'krzyz') {
        // the square: a paved plate a little wider than the house, the cross at its corner in the family's colour
        const m = 1.3, y = TILE_H + 0.02;
        decor.box(cx, y, cz, h.w + 2 * m, 0.06, h.d + 2 * m, this.theme.paved[0]);
        // (no spokes to the stalls: the links show along the roads when a building is selected)
        const px = h.x - m * 0.55, pz = h.z - m * 0.55;
        decor.box(px, y, pz, 0.7, 0.25, 0.7, this.theme.wallTop);
        decor.box(px, y + 0.25, pz, 0.26, 2.5, 0.26, col);
        decor.box(px, y + 2.0, pz, 1.1, 0.2, 0.2, col);
        decor.box(px, y + 2.75, pz, 0.34, 0.2, 0.34, this.theme.roofTower);
        for (const i of a.implementations) {
          const ib = i.buildingId ? bIndex.get(i.buildingId) : undefined;
          if (ib === undefined || i.buildingId === bid) continue;
          const c = buildings[ib], ch = houseRect(c), [ix2, iz2] = centre(c);
          // a stall plot: a quiet kerb frame around the implementation's house (structure, not a signal: the family's
          // colour stays on the cross and on the "implementuje" links of a selection; orange and red are for signals)
          const fy = TILE_H + 0.015, t = 0.35, e = 0.5, kerb = this.theme.kerb;
          decor.box(ix2, fy, ch.z - e, ch.w + 2 * e, 0.05, t, kerb);
          decor.box(ix2, fy, ch.z + ch.d + e, ch.w + 2 * e, 0.05, t, kerb);
          decor.box(ch.x - e, fy, iz2, t, 0.05, ch.d + 2 * e, kerb);
          decor.box(ch.x + ch.w + e, fy, iz2, t, 0.05, ch.d + 2 * e, kerb);
        }
      } else {
        // a port: the gate on the estate's border towards its users (an estate already walled keeps its own gatehouses: the one nearest to the users)
        const area = areaById.get(b.areaId);
        if (!area) continue;
        let walled: SealedWall | undefined;
        for (let p: Area | undefined = area; p && !walled; p = p.parentId ? areaById.get(p.parentId) : undefined) walled = wallOf.get(p.id);
        const users = a.users.map((u) => bIndex.get(u)).filter((i): i is number => i !== undefined).map((i) => centre(buildings[i]));
        const toward: XZ = users.length ? [users.reduce((s, p) => s + p[0], 0) / users.length, users.reduce((s, p) => s + p[1], 0) / users.length] : [cx, area.rect.z - 10];
        let gx: number, gz: number;
        if (walled) {
          const far = (g: { x: number; z: number }) => Math.hypot(g.x - toward[0], g.z - toward[1]);
          ({ x: gx, z: gz } = walled.gates.reduce((m, g) => (far(g) < far(m) ? g : m)));
        }
        else {
          const g = gateSpot(area.rect, toward);
          gx = g.x; gz = g.z;
          const y = plotTop(area.depth) - 0.02, ry = Math.atan2(-g.dz, g.dx);
          for (const s of [-1, 1]) {
            const o = (WALL.gap / 2 + 0.6 + STUB / 2) * s;
            decor.box(g.x + g.dx * o, y, g.z + g.dz * o, STUB, WALL.h, WALL.t, this.theme.wall, 0, ry);
            decor.box(g.x + g.dx * o, y + WALL.h, g.z + g.dz * o, STUB, 0.12, WALL.t + 0.1, this.theme.wallTop, 0, ry);
          }
          gates.push(new THREE.Matrix4().compose(new THREE.Vector3(g.x, y, g.z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(g.nx, g.nz)), new THREE.Vector3(1, 1, 1)));
        }
        lines.push({ points: [[gx, gz], [cx, cz]], color: col, width: 0.45 });
      }
    }
    // a port in an already walled estate adds no decor of its own: there may be nothing to build
    if (!decor.empty) {
      const g = this.k(decor.build());
      const mesh = new THREE.Mesh(g, this.k(new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true })));
      mesh.name = 'abstraction-decor';
      mesh.raycast = () => {};
      this.add(mesh, true);
    }
    if (gates.length) {
      const gh = new THREE.InstancedMesh(this.k(gatehouseGeometry(theme)), this.k(new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true })), gates.length);
      gates.forEach((m, i) => gh.setMatrixAt(i, m));
      gh.name = 'abstraction-gates';
      gh.raycast = () => {};
      gh.computeBoundingSphere();
      this.add(gh, true);
    }
    const ln = screenLines(lines, TILE_H + 0.06, { min: 0.18, k: 0.0011, depthTest: true, opacity: 0.85 });
    if (ln) { ln.name = 'abstraction-spokes'; this.k(ln.geometry); this.k(ln.material as THREE.Material); this.add(ln, true); }
    if (blue.length) this.blueprints(blue);
  }

  private k<T extends { dispose(): void }>(x: T): T { this.keep.push(x); return x; }
  private add(o: THREE.Object3D, detail: boolean): void { this.group.add(o); if (detail) this.detail.push(o); }

  /** The blueprints: every model baked at its place into one translucent fill and one set of edges. */
  private blueprints(list: number[]): void {
    const fill: number[] = [], edge: number[] = [];
    const v = new THREE.Vector3(), m = new THREE.Matrix4();
    for (const bi of list) {
      const b = this.buildings[bi];
      buildingMatrix(b, m);
      m.premultiply(new THREE.Matrix4().makeTranslation(0, TILE_H, 0));
      const geo0 = modelGeometry(b.kind), geo = geo0.index ? geo0.toNonIndexed() : geo0;
      const p = geo.getAttribute('position');
      for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i).applyMatrix4(m); fill.push(v.x, v.y, v.z); }
      for (let t = 0; t < p.count / 3; t++) this.fillOwner.push(bi);
      const eg = new THREE.EdgesGeometry(geo, 25);
      const ep = eg.getAttribute('position');
      for (let i = 0; i < ep.count; i++) { v.fromBufferAttribute(ep, i).applyMatrix4(m); edge.push(v.x, v.y, v.z); }
      // the plan on the ground: the outline of the house
      const h = houseRect(b), y = TILE_H + 0.03;
      const c = [[h.x, h.z], [h.x + h.w, h.z], [h.x + h.w, h.z + h.d], [h.x, h.z + h.d]];
      for (let k = 0; k < 4; k++) { const a = c[k], q = c[(k + 1) % 4]; edge.push(a[0], y, a[1], q[0], y, q[1]); }
      eg.dispose();
      geo.dispose();
      if (geo0 !== geo) geo0.dispose();
    }
    const fg = this.k(new THREE.BufferGeometry());
    fg.setAttribute('position', new THREE.Float32BufferAttribute(fill, 3));
    fg.computeVertexNormals();
    fg.computeBoundingSphere();
    const night = this.theme.name === 'night';
    const fm = new THREE.Mesh(fg, this.k(new THREE.MeshBasicMaterial({ color: night ? 0x4d78b8 : 0xb9d4f5, transparent: true, opacity: 0.32, depthWrite: false, side: THREE.DoubleSide })));
    fm.name = 'abstraction-blueprint';
    fm.renderOrder = 2;
    this.meshes.push(fm);
    this.group.add(fm);
    const eg = this.k(new THREE.BufferGeometry());
    eg.setAttribute('position', new THREE.Float32BufferAttribute(edge, 3));
    eg.computeBoundingSphere();
    this.edges = new THREE.LineSegments(eg, this.k(new THREE.LineBasicMaterial({ color: night ? 0x9cc4ff : 0x2f6fd6, transparent: true, opacity: 0.9 })));
    this.edges.name = 'abstraction-blueprint-edges';
    this.edges.renderOrder = 3;
    this.edges.raycast = () => {};
    this.group.add(this.edges);
  }

  /** Index of the building whose blueprint a raycast hit, or -1. */
  ownerOf(hit: THREE.Intersection): number {
    if (!this.meshes.includes(hit.object as THREE.Mesh) || hit.faceIndex == null) return -1;
    return this.fillOwner[hit.faceIndex] ?? -1;
  }

  /** The squares, gates and spokes from mid zoom (as the walls); the blueprints' edges whenever the models show. */
  setDetail(ppm: number): boolean {
    const mid = ppm >= LOD_PPM * WALL_LOD, far = ppm < LOD_PPM;
    if (mid === this.mid && far === this.far) return false;
    this.mid = mid;
    this.far = far;
    for (const o of this.detail) o.visible = mid;
    if (this.edges) this.edges.visible = !far;
    return true;
  }

  /**
   * The "implementuje" links of the selected building `selId`: along the roads from door to door (one search over
   * `net` per selection, kept until the links change), an arc where no road connects the two; a hollow arrowhead at
   * the abstraction, structural ones dashed.
   */
  setLinks(links: ImplLink[], bIndex: Map<string, number>, net: Network | null = null, selId: string | null = null): void {
    const key = (selId ?? '') + '#' + links.map((l) => `${l.from}>${l.to}:${l.style}`).join('|');
    if (key === this.linkKey) return;
    this.linkKey = key;
    if (this.links) { this.group.remove(this.links); this.links.geometry.dispose(); (this.links.material as THREE.Material).dispose(); this.links = null; }
    const paths = selId ? implPaths(net, links, selId) : links.map(() => null);
    const lines: Line[] = [], heads = new Set<string>();
    // thinner than an arc (the road is the line's place), a larger head so it reads hollow; on the left half of the
    // road, as the streets keep to its right
    const head = 3, half = 1.6;
    links.forEach((l, k) => {
      const fi = bIndex.get(l.from), ti = bIndex.get(l.to);
      if (fi === undefined || ti === undefined) return;
      const a = this.ix.byId.get(l.abstractionId);
      const color = a ? styleColor(a, l.style) : IMPL_COL;
      let full: XZ[], shaft: XZ[];
      const road = paths[k];
      let w = 0.9;
      if (road) { full = ribbonEdges(road, 2 * ROAD_SIDE).left; shaft = trimEnd(full, head * 0.9); w = 0.6; }
      else {
        const from = centre(this.buildings[fi]), to = centre(this.buildings[ti]), th = houseRect(this.buildings[ti]);
        const stop = Math.min(th.w, th.d) / 2 + 0.8;
        full = implArc(from, to, stop);
        shaft = implArc(from, to, stop + head * 0.9);
      }
      if (full.length < 2) return;
      lines.push({ points: shaft, color, width: w, dash: l.structural });
      // on a road the head points the way of the last stretch (the drive into the door), so the links reaching one door
      // share one head instead of fanning out over the lot
      const tipLine = road ? full.slice(-2) : full;
      const hk = `${color}:${tipLine.map((p) => p.map((v) => v.toFixed(2)).join(',')).join(';')}`;
      if (heads.has(hk)) return;
      heads.add(hk);
      for (const s of hollowHead(tipLine, head, half)) lines.push({ points: s, color, width: w * 0.85 });
    });
    const m = screenLines(lines, TILE_H + 0.4, { min: 0.35, k: 0.0026, depthTest: false, opacity: 0.95 });
    if (!m) return;
    m.name = 'abstraction-links';
    m.renderOrder = 8;
    this.links = m;
    this.group.add(m);
  }

  dispose(): void {
    for (const d of this.keep) d.dispose();
    for (const o of this.group.children) if ((o as THREE.InstancedMesh).isInstancedMesh) (o as THREE.InstancedMesh).dispose();
    if (this.links) { this.links.geometry.dispose(); (this.links.material as THREE.Material).dispose(); }
  }
}

