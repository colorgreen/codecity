// Resources on the map: one procedural model per kind, clearly not a building (a mine's headframe over its shaft with
// an ore heap and a rail cart, a stepped quarry with a crane, a harbour jetty with a moored ship, an ice house, a post
// station, a dovecote, a pantry), standing on a yard; grey massing like the buildings. Pickable. Selected links are drawn along their points like
// flows: width by reads and writes, arrows by direction, `bypass` in the warning colour.
import * as THREE from 'three';
import type { Island, Resource, ResourceKind } from '../types';
import { ModelBuilder } from './models';
import { inRing } from '../logic/coast';
import { dedupePts, polyLength, pointAtLength, ribbon, type XZ } from '../logic/polyline';
import { LINK_COL, linkDirection, linkWidth } from '../logic/resources';
import type { ResourceLink } from '../types';
import { flatGeometry } from './flat';
import { ROAD_Y } from './network';

const C = {
  dirt: 0xb59a72, stone: 0x9d978c, dark: 0x4a4640, wood: 0x8a6440, roof: 0x9c4f3c, iron: 0x5b5f66, ore: 0xd4ac3f,
  white: 0xefe9da, ice: 0xcfe6f2, hull: 0x6b4a2f, sail: 0xf4f0e4, red: 0xb8352f, blue: 0x3d6fb0, rail: 0x6e675c, grey: 0xb3ad9f,
};

/** The model of a resource in local coordinates: centred on its footprint, the front (jetty, shaft) towards -z. */
export function resourceModel(kind: ResourceKind, w: number, d: number): THREE.BufferGeometry {
  const m = new ModelBuilder(true);
  // the yard
  m.box(0, 0, 0, w, 0.25, d, kind === 'external' ? C.wood : C.dirt);
  if (kind === 'database') {
    // headframe: four legs, a top platform and the sheave wheel; the winding house; an ore heap; rails and a cart
    const hx = -w * 0.18, hz = -d * 0.1;
    for (const [dx, dz] of [[-1.4, -1.4], [1.4, -1.4], [-1.4, 1.4], [1.4, 1.4]]) m.box(hx + dx * 0.8, 0.25, hz + dz * 0.8, 0.35, 7.2, 0.35, C.iron);
    for (const y of [2.4, 4.8]) m.box(hx, 0.25 + y, hz, 2.6, 0.22, 2.6, C.iron);
    m.box(hx, 7.4, hz, 3, 0.4, 3, C.dark);
    m.disc(hx, 8.6, hz, 1.3, 0.25, C.dark, 0, 0, 14);
    m.disc(hx, 8.6, hz, 0.5, 0.35, C.ore, 0, 0.6, 8);
    m.box(hx, 0.25, hz, 1.6, 0.6, 1.6, C.dark);
    m.box(hx + 4.2, 0.25, hz + 0.4, 3.6, 2.6, 3.4, C.stone);
    m.gable(hx + 4.2, 2.85, hz + 0.4, 3.8, 3.6, 1.4, C.roof, false);
    m.cone(w * 0.24, 0.25, d * 0.18, 2.6, 2.8, C.ore, 9);
    m.cone(w * 0.24 + 1.6, 0.25, d * 0.18 + 1.4, 1.5, 1.7, C.ore, 8);
    m.box(0, 0.25, d * 0.36, w * 0.8, 0.12, 0.18, C.rail);
    m.box(0, 0.25, d * 0.36 + 0.9, w * 0.8, 0.12, 0.18, C.rail);
    m.box(-w * 0.05, 0.4, d * 0.36 + 0.45, 1.6, 0.9, 1.4, C.iron);
    m.box(-w * 0.05, 1.3, d * 0.36 + 0.45, 1.3, 0.3, 1.1, C.ore);
  } else if (kind === 'files') {
    // stepped stone faces round a pit, cut blocks and a little crane
    for (let k = 0; k < 3; k++) {
      const s = 1 - k * 0.24, y = 0.25 + k * 1.1;
      m.box(-w * 0.2 + k * 0.8, y, -d * 0.12 + k * 0.6, w * 0.55 * s, 1.1, d * 0.6 * s, k % 2 ? C.grey : C.stone);
    }
    for (const [x, z] of [[w * 0.22, d * 0.25], [w * 0.32, d * 0.05], [w * 0.15, d * 0.33]]) m.box(x, 0.25, z, 1.2, 0.9, 0.9, C.grey);
    const cx = w * 0.3, cz = -d * 0.3;
    m.box(cx, 0.25, cz, 0.35, 6.2, 0.35, C.wood);
    m.box(cx - 2, 6.2, cz, 5.2, 0.3, 0.3, C.wood);
    m.box(cx - 4.2, 3.8, cz, 0.06, 2.4, 0.06, C.dark);
    m.box(cx - 4.2, 3.4, cz, 0.9, 0.6, 0.9, C.grey);
  } else if (kind === 'external') {
    // a jetty reaching out over the water (local -z) and a ship moored along it
    m.box(0, 0.25, -d / 2 - 6, 2.6, 0.3, 12, C.wood);
    for (let z = -d / 2 - 1; z > -d / 2 - 12; z -= 3) for (const x of [-1.2, 1.2]) m.box(x, -1.2, z, 0.3, 1.8, 0.3, C.dark);
    const sx = 3.6, sz = -d / 2 - 7;
    m.profile([[-1.4, 0.9], [1.4, 0.9], [1.0, -0.3], [-1.0, -0.3]], 8.5, C.hull, new THREE.Matrix4().makeTranslation(sx, -0.4, sz));
    m.box(sx, 0.5, sz, 2.6, 0.12, 8.2, C.wood);
    m.box(sx, 0.62, sz + 2.4, 1.8, 1.1, 2, C.white);
    m.box(sx, 0.6, sz - 0.6, 0.18, 6.4, 0.18, C.wood);
    m.box(sx, 2.2, sz - 0.6, 0.08, 3.8, 3.2, C.sail);
    m.box(sx, 6.6, sz - 0.6, 0.6, 0.4, 0.06, C.red);
    // a harbour master's hut and crates on the yard
    m.box(-w * 0.25, 0.25, d * 0.1, 3.4, 2.4, 3, C.white);
    m.gable(-w * 0.25, 2.65, d * 0.1, 3.6, 3.2, 1.3, C.blue, true);
    for (const [x, z] of [[w * 0.2, d * 0.2], [w * 0.3, -d * 0.05], [w * 0.1, -d * 0.2]]) m.box(x, 0.25, z, 1.1, 1.1, 1.1, C.wood);
  } else if (kind === 'cache') {
    m.dome(0, 0.25, 0, Math.min(w, d) * 0.3, C.ice);
    m.box(0, 0.25, -Math.min(w, d) * 0.3, 1.4, 1.8, 1.2, C.stone);
  } else if (kind === 'queue') {
    m.box(0, 0.25, 0, w * 0.5, 2.8, d * 0.4, C.white);
    m.gable(0, 3.05, 0, w * 0.54, d * 0.44, 1.6, C.roof, true);
    m.box(w * 0.32, 0.25, 0, 0.18, 5.5, 0.18, C.wood);
    m.box(w * 0.32 + 0.6, 4.8, 0, 1.2, 0.7, 0.05, C.ore);
    m.box(-w * 0.3, 0.25, d * 0.3, 0.8, 1.2, 0.6, C.red);
  } else if (kind === 'mail') {
    m.cyl(0, 0.25, 0, 1.6, 1.4, 5, C.white, 10);
    m.cone(0, 5.25, 0, 2, 2.2, C.roof, 10);
    for (let k = 0; k < 4; k++) m.box(Math.cos(k * 1.57) * 1.5, 3.5, Math.sin(k * 1.57) * 1.5, 0.5, 0.5, 0.5, C.dark);
  } else {
    // storage: a pantry with barrels and sacks
    m.box(0, 0.25, 0, w * 0.5, 2.4, d * 0.45, C.white);
    m.gable(0, 2.65, 0, w * 0.54, d * 0.5, 1.5, C.roof, true);
    for (const [x, z] of [[w * 0.34, d * 0.2], [w * 0.34, -d * 0.05], [-w * 0.34, d * 0.28]]) m.cyl(x, 0.25, z, 0.55, 0.6, 1.2, C.wood, 8);
  }
  return m.build();
}

/** Direction (radians, rotation about +y) that turns a harbour's jetty towards the nearest open water. */
export function seaward(r: Pick<Resource, 'x' | 'z' | 'w' | 'd'>, islands: Pick<Island, 'outline'>[]): number {
  const cx = r.x + r.w / 2, cz = r.z + r.d / 2;
  let best = 0, bestD = Infinity;
  for (let k = 0; k < 16; k++) {
    const a = (k / 16) * Math.PI * 2, dx = Math.cos(a), dz = Math.sin(a);
    let t = 0;
    while (t < 120 && islands.some((i) => inRing([cx + dx * t, cz + dz * t], i.outline))) t += 2;
    if (t < bestD) { bestD = t; best = a; }
  }
  // the model's front is local -z: rotate -z onto (cos a, sin a)
  return -best - Math.PI / 2;
}

export class ResourceLayer {
  group = new THREE.Group();
  meshes: THREE.Mesh[] = [];
  private mat = new THREE.MeshLambertMaterial({ vertexColors: true });
  private links: THREE.Mesh | null = null;
  private linkMat = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.9, depthWrite: false, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6 });
  private selMat = new THREE.MeshBasicMaterial({ color: 0xffd21f, transparent: true, opacity: 0.95, depthTest: false, side: THREE.DoubleSide });
  private sel: THREE.Mesh | null = null;
  private key = '';

  constructor(private resources: Resource[], islands: Island[]) {
    for (const r of resources) {
      const mesh = new THREE.Mesh(resourceModel(r.kind, r.w, r.d), this.mat);
      mesh.position.set(r.x + r.w / 2, 0, r.z + r.d / 2);
      if (r.kind === 'external') mesh.rotation.y = seaward(r, islands);
      mesh.name = 'resource';
      mesh.userData.resourceId = r.id;
      this.meshes.push(mesh);
      this.group.add(mesh);
    }
  }

  resourceOf(hit: THREE.Intersection): Resource | null {
    const id = hit.object.userData.resourceId as string | undefined;
    return id ? this.resources.find((r) => r.id === id) ?? null : null;
  }

  /** Draw these links (an empty list clears them); `selected` gets a yellow outline round its yard. */
  show(list: { resource: Resource; link: ResourceLink }[], selected: string | null): void {
    const key = list.map((x) => x.resource.id + x.link.areaId).join('|') + '#' + selected;
    if (key === this.key) return;
    this.key = key;
    if (this.links) { this.group.remove(this.links); this.links.geometry.dispose(); this.links = null; }
    if (this.sel) { this.group.remove(this.sel); this.sel.geometry.dispose(); this.sel = null; }
    const tris: XZ[] = [], rgba: number[] = [];
    const c = new THREE.Color();
    for (const { link } of list) {
      const pts = dedupePts(link.points);
      if (pts.length < 2) continue;
      const w = linkWidth(link), out = linkDirection(link) === 'out';
      c.setHex(link.flags.includes('bypass') ? LINK_COL.bypass : LINK_COL.plain);
      const t = ribbon(pts, w);
      // arrows every 9 m: a pale chevron pointing along the main direction
      const L = polyLength(pts);
      for (let s = 6; s < L - 4; s += 9) {
        const p = pointAtLength(pts, s), dx = out ? p.dx : -p.dx, dz = out ? p.dz : -p.dz;
        const nx = -dz * w * 0.42, nz = dx * w * 0.42;
        t.push([p.x - dx * 1.2 + nx, p.z - dz * 1.2 + nz], [p.x + dx * 1.2, p.z + dz * 1.2], [p.x - dx * 1.2 - nx, p.z - dz * 1.2 - nz]);
      }
      const arrows = t.length - ribbon(pts, w).length;
      for (let i = 0; i < t.length - arrows; i++) rgba.push(c.r, c.g, c.b, 0.85);
      for (let i = 0; i < arrows; i++) rgba.push(1, 1, 1, 0.95);
      tris.push(...t);
    }
    if (tris.length) {
      this.links = new THREE.Mesh(flatGeometry(tris, ROAD_Y + 0.12, rgba), this.linkMat);
      this.links.renderOrder = 5;
      this.links.raycast = () => {};
      this.group.add(this.links);
    }
    const r = selected ? this.resources.find((x) => x.id === selected) : null;
    if (r) {
      const ring: XZ[] = [[r.x - 0.6, r.z - 0.6], [r.x + r.w + 0.6, r.z - 0.6], [r.x + r.w + 0.6, r.z + r.d + 0.6], [r.x - 0.6, r.z + r.d + 0.6]];
      this.sel = new THREE.Mesh(flatGeometry(ribbon([...ring, ring[0], ring[1]], 0.6), 0.6), this.selMat);
      this.sel.renderOrder = 6;
      this.sel.raycast = () => {};
      this.group.add(this.sel);
    }
  }

  dispose(): void {
    this.show([], null);
    for (const m of this.meshes) m.geometry.dispose();
    this.mat.dispose(); this.linkMat.dispose(); this.selMat.dispose();
  }
}
