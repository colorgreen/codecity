// Bridges and piers over the river, drawn as plain slabs: a flat deck at road level with a thin fascia under it and a
// low parapet along both edges; a pier (an API nobody on the map calls) ends in a little round platform over the
// water. One merged mesh for decks, fascias and parapets, and an invisible ribbon per bridge for picking.
import * as THREE from 'three';
import type { Bridge, Island } from '../types';
import type { Theme } from './theme';
import { dedupePts, disc, ribbon, ribbonEdges, type XZ } from '../logic/polyline';
import { flatGeometry } from './flat';

/** Height of the deck: just at the road surface, so overlays and carts ride over it. */
export const DECK_Y = 0.4;
/** Parapet height and the slab's thickness under the deck. */
const RAIL_H = 0.32, SLAB = 0.45;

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

  constructor(private bridges: Bridge[], _islands: Island[], theme: Theme) {
    const t = new Tris();
    const pickTris: XZ[] = [];
    for (const b of bridges) {
      const pts = dedupePts(b.points);
      if (pts.length < 2) continue;
      const w = b.width, pier = !b.toCityId;
      t.tri2d(ribbon(pts, w), DECK_Y, theme.deck);
      const { left, right } = ribbonEdges(pts, w);
      // a thin fascia under the deck and a low parapet on its edges (both faces, the material is double-sided)
      t.wall(left, DECK_Y - SLAB, DECK_Y + RAIL_H, theme.pillar);
      t.wall([...right].reverse(), DECK_Y - SLAB, DECK_Y + RAIL_H, theme.pillar);
      t.tri2d(ribbon(left, 0.3), DECK_Y + RAIL_H, theme.rail);
      t.tri2d(ribbon(right, 0.3), DECK_Y + RAIL_H, theme.rail);
      if (pier) {
        const end = pts[pts.length - 1];
        t.tri2d(disc(end[0], end[1], w * 0.95, 14), DECK_Y + 0.01, theme.deck);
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
    this.pick = new THREE.Mesh(this.k(flatGeometry(pickTris, DECK_Y + 0.3)), this.k(new THREE.MeshBasicMaterial()));
    this.pick.visible = false;
    this.pick.name = 'bridges-pick';
    this.group.add(mesh, this.pick);
  }

  private k<T extends { dispose(): void }>(x: T): T { this.keep.push(x); return x; }

  bridgeOf(hit: THREE.Intersection): Bridge | null {
    if (hit.object !== this.pick || hit.faceIndex == null) return null;
    const id = this.owner[hit.faceIndex];
    return this.bridges.find((b) => b.id === id) ?? null;
  }

  dispose(): void { for (const d of this.keep) d.dispose(); }
}
