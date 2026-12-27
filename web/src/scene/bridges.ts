// Bridges and piers over the river: a flat deck at road level with fascias down to the water and railings, pillars
// standing in the water, and posts along the railings; a pier (an API nobody on the map calls) ends in a little
// platform over the water. One merged mesh for decks, fascias and railings, two instanced meshes, and an invisible
// ribbon per bridge for picking.
import * as THREE from 'three';
import type { Bridge, Island } from '../types';
import type { Theme } from './theme';
import { dedupePts, disc, polyLength, pointAtLength, ribbon, ribbonEdges, type XZ } from '../logic/polyline';
import { inRing } from '../logic/coast';
import { flatGeometry } from './flat';
import { setTRS, unitBox, unitCylinder } from './geometries';
import { WATER_Y } from './levels';

/** Height of the deck: just at the road surface, so overlays and carts ride over it. */
export const DECK_Y = 0.4;
const RAIL_H = 0.95;

class Tris {
  pos: number[] = []; nrm: number[] = []; col: number[] = [];
  private c = new THREE.Color();
  /** quad a-b-c-d (counter-clockwise seen from the side the normal points to) */
  quad(a: number[], b: number[], c: number[], d: number[], n: number[], hex: number): void {
    this.c.setHex(hex);
    for (const p of [a, b, c, a, c, d]) { this.pos.push(...p); this.nrm.push(...n); this.col.push(this.c.r, this.c.g, this.c.b); }
  }
  tri2d(tris: XZ[], y: number, hex: number): void {
    this.c.setHex(hex);
    for (let i = 0; i + 2 < tris.length; i += 3) {
      const [a, b, c] = [tris[i], tris[i + 1], tris[i + 2]];
      const up = (b[1] - a[1]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[1] - a[1]) >= 0;
      for (const p of up ? [a, b, c] : [a, c, b]) { this.pos.push(p[0], y, p[1]); this.nrm.push(0, 1, 0); this.col.push(this.c.r, this.c.g, this.c.b); }
    }
  }
  /** vertical strip along a polyline from y0 to y1 */
  wall(line: XZ[], y0: number, y1: number, hex: number): void {
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i], dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1;
      this.quad([a[0], y0, a[1]], [b[0], y0, b[1]], [b[0], y1, b[1]], [a[0], y1, a[1]], [dz / l, 0, -dx / l], hex);
    }
  }
  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.computeBoundingSphere();
    return g;
  }
}

export class BridgeLayer {
  group = new THREE.Group();
  /** invisible ribbons, one run of faces per bridge */
  pick: THREE.Mesh;
  private owner: string[] = [];
  private keep: { dispose(): void }[] = [];

  constructor(private bridges: Bridge[], islands: Island[], theme: Theme) {
    const t = new Tris();
    const posts: [number, number][] = [];
    const pillars: { x: number; z: number; w: number; rot: number }[] = [];
    const pickTris: XZ[] = [];
    const onLand = (p: XZ) => islands.some((i) => inRing(p, i.outline));
    for (const b of bridges) {
      const pts = dedupePts(b.points);
      if (pts.length < 2) continue;
      const w = b.width, pier = !b.toCityId;
      t.tri2d(ribbon(pts, w), DECK_Y, theme.deck);
      const { left, right } = ribbonEdges(pts, w);
      // fascias down to the water, railings above the deck (both faces, the material is double-sided)
      t.wall(left, WATER_Y, DECK_Y, theme.pillar);
      t.wall([...right].reverse(), WATER_Y, DECK_Y, theme.pillar);
      const inset = (side: XZ[], k: number) => side.map((p, i): XZ => [p[0] + (pts[i][0] - p[0]) * k, p[1] + (pts[i][1] - p[1]) * k]);
      const rl = inset(left, 0.12), rr = inset(right, 0.12);
      t.wall(rl, DECK_Y, DECK_Y + RAIL_H, theme.rail);
      t.wall([...rr].reverse(), DECK_Y, DECK_Y + RAIL_H, theme.rail);
      const len = polyLength(pts);
      for (let s = 1; s < len - 0.5; s += 3.2) {
        const p = pointAtLength(pts, s), hx = -p.dz * (w / 2 - w * 0.06), hz = p.dx * (w / 2 - w * 0.06);
        posts.push([p.x + hx, p.z + hz], [p.x - hx, p.z - hz]);
      }
      // pillars every ~9 m where the deck is over water
      for (let s = 4.5; s < len - 2; s += 9) {
        const p = pointAtLength(pts, s);
        if (!onLand([p.x, p.z])) pillars.push({ x: p.x, z: p.z, w: w + 0.8, rot: -Math.atan2(p.dz, p.dx) - Math.PI / 2 });
      }
      if (pier) {
        const end = pts[pts.length - 1];
        t.tri2d(disc(end[0], end[1], w * 0.95, 14), DECK_Y + 0.01, theme.deck);
        pillars.push({ x: end[0], z: end[1], w: w * 1.4, rot: 0 });
      }
      const pk = ribbon(pts, w + 2.5);
      if (pier) { const e = pts[pts.length - 1]; pk.push(...disc(e[0], e[1], w * 1.2, 10)); }
      pickTris.push(...pk);
      for (let i = 0; i < pk.length / 3; i++) this.owner.push(b.id);
    }
    const mat = this.k(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }));
    const mesh = new THREE.Mesh(this.k(t.geometry()), mat);
    mesh.name = 'bridges';
    mesh.raycast = () => {};
    const box = this.k(unitBox()), cyl = this.k(unitCylinder(6));
    const pil = new THREE.InstancedMesh(box, this.k(new THREE.MeshLambertMaterial({ color: theme.pillar })), Math.max(1, pillars.length));
    pillars.forEach((p, i) => setTRS(pil, i, p.x, WATER_Y - 1.5, p.z, p.w, DECK_Y - WATER_Y + 1.4, 1.3, p.rot));
    pil.count = pillars.length;
    const post = new THREE.InstancedMesh(cyl, this.k(new THREE.MeshLambertMaterial({ color: theme.rail })), Math.max(1, posts.length));
    posts.forEach(([x, z], i) => setTRS(post, i, x, DECK_Y, z, 0.28, RAIL_H + 0.18, 0.28));
    post.count = posts.length;
    for (const m of [pil, post]) { m.instanceMatrix.needsUpdate = true; m.computeBoundingSphere(); m.raycast = () => {}; this.k(m); }
    pil.name = 'bridge-pillars';
    post.name = 'bridge-posts';
    this.pick = new THREE.Mesh(this.k(flatGeometry(pickTris, DECK_Y + 0.3)), this.k(new THREE.MeshBasicMaterial()));
    this.pick.visible = false;
    this.pick.name = 'bridges-pick';
    this.group.add(mesh, pil, post, this.pick);
  }

  private k<T extends { dispose(): void }>(x: T): T { this.keep.push(x); return x; }

  bridgeOf(hit: THREE.Intersection): Bridge | null {
    if (hit.object !== this.pick || hit.faceIndex == null) return null;
    const id = this.owner[hit.faceIndex];
    return this.bridges.find((b) => b.id === id) ?? null;
  }

  dispose(): void { for (const d of this.keep) d.dispose(); }
}
