// Procedural low-poly models, one per building kind (docs/contract.md, BuildingKind table).
// Every model stands in a unit footprint (x, z in -0.5..0.5, base on y = 0, front facing +z) and is merged into one
// geometry with vertex colours (`color`) and a window glow weight (`glow`, lit at night). The scene scales a model
// uniformly to the building's footprint, so its height never encodes a metric.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { AnnexKind, BuildingKind, ShapeKind } from '../types';
import { KIND_INFO } from '../logic/kinds';

// restrained medieval palette
const P = {
  stone: 0xa9a296, stoneD: 0x7f7a70, stoneL: 0xcbc2b0, plaster: 0xebe0c8, timber: 0x4f3826, wood: 0x8a6440,
  woodL: 0xb88b58, woodG: 0x9a8468, dark: 0x2b2420, win: 0x3b3d46, brick: 0xa65b3e, brickD: 0x7d3f2b,
  slate: 0x56606b, terracotta: 0x9c4f3c, thatch: 0xc9a55a, white: 0xf1ede2, iron: 0x3a3a3e, gold: 0xd9ad2a,
  red: 0xb8352f, glass: 0x9fc3d6, lamp: 0xffd77a, water: 0x4f8fc0, cloth: 0xefe9da,
};

type V3 = [number, number, number];

export class ModelBuilder {
  private parts: THREE.BufferGeometry[] = [];
  private col = new THREE.Color();

  /** Add a geometry with one colour; `m` places it in the model. */
  add(g: THREE.BufferGeometry, color: number, m?: THREE.Matrix4, glow = 0): void {
    const geo = g.index ? g.toNonIndexed() : g;
    if (g.index) g.dispose();
    for (const name of Object.keys(geo.attributes)) if (name !== 'position' && name !== 'normal') geo.deleteAttribute(name);
    geo.clearGroups();
    if (m) geo.applyMatrix4(m);
    const n = geo.attributes.position.count;
    this.col.setHex(color);
    const c = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { c[i * 3] = this.col.r; c[i * 3 + 1] = this.col.g; c[i * 3 + 2] = this.col.b; }
    geo.setAttribute('color', new THREE.BufferAttribute(c, 3));
    geo.setAttribute('glow', new THREE.BufferAttribute(new Float32Array(n).fill(glow), 1));
    this.parts.push(geo);
  }

  /** Box with its base at y0. */
  box(x: number, y0: number, z: number, w: number, h: number, d: number, color: number, glow = 0, ry = 0): this {
    this.add(new THREE.BoxGeometry(w, h, d), color, tr([x, y0 + h / 2, z], [0, ry, 0]), glow);
    return this;
  }

  /** Vertical cylinder or frustum with its base at y0. */
  cyl(x: number, y0: number, z: number, rBottom: number, rTop: number, h: number, color: number, seg = 10, glow = 0): this {
    this.add(new THREE.CylinderGeometry(rTop, rBottom, h, seg), color, tr([x, y0 + h / 2, z]), glow);
    return this;
  }

  cone(x: number, y0: number, z: number, r: number, h: number, color: number, seg = 10): this {
    this.add(new THREE.ConeGeometry(r, h, seg), color, tr([x, y0 + h / 2, z]));
    return this;
  }

  /** Four-sided pyramid (hip roof) over a w x d rectangle. */
  pyramid(x: number, y0: number, z: number, w: number, d: number, h: number, color: number): this {
    const g = new THREE.ConeGeometry(Math.SQRT1_2, 1, 4).rotateY(Math.PI / 4).scale(w, h, d);
    this.add(g, color, tr([x, y0 + h / 2, z]));
    return this;
  }

  /** Gable roof (triangular prism): ridge along X (`alongX`) or Z, `len` along the ridge, `width` across. */
  gable(x: number, y0: number, z: number, len: number, width: number, h: number, color: number, alongX = true): this {
    const s = new THREE.Shape([new THREE.Vector2(-width / 2, 0), new THREE.Vector2(width / 2, 0), new THREE.Vector2(0, h)]);
    const g = new THREE.ExtrudeGeometry(s, { depth: len, bevelEnabled: false }).translate(0, 0, -len / 2);
    // shape: x across, y up; extruded along z, so the ridge runs along z
    if (alongX) g.rotateY(Math.PI / 2);
    this.add(g, color, tr([x, y0, z]));
    return this;
  }

  /** Prism from any XY profile extruded along Z (centred on z). */
  profile(pts: [number, number][], depth: number, color: number, m?: THREE.Matrix4, glow = 0): this {
    const s = new THREE.Shape(pts.map(([a, b]) => new THREE.Vector2(a, b)));
    const g = new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: false }).translate(0, 0, -depth / 2);
    this.add(g, color, m, glow);
    return this;
  }

  /** Half cylinder lying along X (barrel roof), flat side down at y0. */
  barrel(x: number, y0: number, z: number, len: number, r: number, color: number, seg = 10): this {
    const g = new THREE.CylinderGeometry(r, r, len, seg, 1, false, 0, Math.PI).rotateZ(Math.PI / 2);
    this.add(g, color, tr([x, y0, z]));
    return this;
  }

  /** Hemisphere with its base at y0. */
  dome(x: number, y0: number, z: number, r: number, color: number): this {
    this.add(new THREE.SphereGeometry(r, 12, 5, 0, Math.PI * 2, 0, Math.PI / 2), color, tr([x, y0, z]));
    return this;
  }

  /** Disc facing +Z (clock face, wheel, rose window). */
  disc(x: number, y: number, z: number, r: number, t: number, color: number, ry = 0, glow = 0, seg = 12): this {
    this.add(new THREE.CylinderGeometry(r, r, t, seg).rotateX(Math.PI / 2), color, tr([x, y, z], [0, ry, 0]), glow);
    return this;
  }

  /** Merlons along the top edge of a w x d rectangle centred on (x, z). */
  merlons(x: number, y0: number, z: number, w: number, d: number, n: number, size: number, h: number, color: number): this {
    for (let i = 0; i < n; i++) {
      const t = n === 1 ? 0 : -0.5 + i / (n - 1);
      const ax = x + t * (w - size), az = z + t * (d - size);
      this.box(ax, y0, z - d / 2 + size / 2, size, h, size, color);
      this.box(ax, y0, z + d / 2 - size / 2, size, h, size, color);
      if (i > 0 && i < n - 1) {
        this.box(x - w / 2 + size / 2, y0, az, size, h, size, color);
        this.box(x + w / 2 - size / 2, y0, az, size, h, size, color);
      }
    }
    return this;
  }

  /** Windows on the four faces of a box (glowing at night). */
  windows(x: number, y: number, z: number, w: number, d: number, nx: number, nz: number, ww: number, wh: number, faces = 'nsew'): this {
    const t = 0.012;
    for (let i = 0; i < nx; i++) {
      const wx = x - w / 2 + (w * (i + 0.5)) / nx;
      if (faces.includes('s')) this.box(wx, y, z + d / 2 + t / 2, ww, wh, t, P.win, 1);
      if (faces.includes('n')) this.box(wx, y, z - d / 2 - t / 2, ww, wh, t, P.win, 1);
    }
    for (let i = 0; i < nz; i++) {
      const wz = z - d / 2 + (d * (i + 0.5)) / nz;
      if (faces.includes('e')) this.box(x + w / 2 + t / 2, y, wz, t, wh, ww, P.win, 1);
      if (faces.includes('w')) this.box(x - w / 2 - t / 2, y, wz, t, wh, ww, P.win, 1);
    }
    return this;
  }

  build(): THREE.BufferGeometry {
    const g = mergeGeometries(this.parts, false)!;
    for (const p of this.parts) p.dispose();
    this.parts = [];
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return g;
  }
}

const tmpE = new THREE.Euler();
const tmpQ = new THREE.Quaternion();
/** Transform: translation, rotation (radians, XYZ) and scale. */
export function tr(p: V3, r: V3 = [0, 0, 0], s: V3 = [1, 1, 1]): THREE.Matrix4 {
  tmpQ.setFromEuler(tmpE.set(r[0], r[1], r[2]));
  return new THREE.Matrix4().compose(new THREE.Vector3(...p), tmpQ, new THREE.Vector3(...s));
}

/** Thin slab sloping down towards +z: from height `yBack` at z0 to `yFront` at z1 (lean-to and stall roofs). */
function slope(m: ModelBuilder, x: number, w: number, z0: number, z1: number, yBack: number, yFront: number, t: number, color: number): void {
  const dz = z1 - z0, dy = yFront - yBack;
  const len = Math.hypot(dz, dy);
  const ang = Math.atan2(-dy, dz);
  m.add(new THREE.BoxGeometry(w, t, len), color, tr([x, (yBack + yFront) / 2 + t / 2, (z0 + z1) / 2], [ang, 0, 0]));
}

/** Arched opening on a face at z (dark rectangle with a round top). */
function arch(m: ModelBuilder, x: number, y0: number, z: number, w: number, h: number, color = P.dark): void {
  m.box(x, y0, z, w, h - w / 2, 0.02, color);
  m.disc(x, y0 + h - w / 2, z, w / 2, 0.02, color);
}

function flag(m: ModelBuilder, x: number, z: number, y0: number, pole: number, color: number, fw = 0.26, fh = 0.16): void {
  m.cyl(x, y0, z, 0.014, 0.012, pole, P.timber, 5);
  m.box(x + fw / 2 + 0.01, y0 + pole - fh - 0.02, z, fw, fh, 0.014, color);
}

const K = (k: BuildingKind) => KIND_INFO[k].color;

// ---- the twenty models ----------------------------------------------------------------------------------------

/** controller: komora celna, stone customs house with an arch, a hip roof, a flag and a toll barrier. */
function customs(m: ModelBuilder): void {
  m.box(0, 0, -0.06, 0.92, 0.06, 0.7, P.stoneD);
  m.box(0, 0.06, -0.06, 0.84, 0.46, 0.6, P.stone);
  for (const sx of [-1, 1]) m.box(sx * 0.4, 0.06, 0.245, 0.08, 0.48, 0.04, P.stoneL);
  m.box(0, 0.06, 0.25, 0.36, 0.38, 0.03, P.stoneL);
  arch(m, 0, 0.06, 0.27, 0.26, 0.32);
  m.windows(0, 0.3, -0.06, 0.84, 0.6, 4, 3, 0.07, 0.12, 'nwe');
  m.pyramid(0, 0.52, -0.06, 0.94, 0.7, 0.26, K('controller'));
  flag(m, -0.3, -0.24, 0.6, 0.62, 0xc6362f, 0.28, 0.17);
  // toll barrier: two posts and a striped boom
  m.box(-0.4, 0, 0.42, 0.05, 0.2, 0.05, P.timber).box(0.36, 0, 0.42, 0.04, 0.14, 0.04, P.timber);
  for (let i = 0; i < 6; i++) m.box(-0.36 + i * 0.12 + 0.06, 0.16, 0.42, 0.12, 0.035, 0.035, i % 2 ? P.white : 0xc6362f);
}

/** service: manufaktura, brick factory hall with a sawtooth roof of glazed teeth and a tall chimney. */
export const FACTORY_SMOKE: V3 = [0.3, 1.36, -0.22];
function factory(m: ModelBuilder): void {
  m.box(0, 0, 0, 0.96, 0.05, 0.74, P.stoneD);
  m.box(0, 0.05, 0, 0.92, 0.32, 0.7, P.brick);
  m.windows(0, 0.13, 0, 0.92, 0.7, 5, 3, 0.09, 0.15, 'swe');
  m.box(-0.28, 0.05, 0.356, 0.18, 0.22, 0.02, P.dark);
  // three teeth: slope rises to a vertical glazed face, ridges run front to back so the front shows the zigzag
  const tw = 0.92 / 3;
  for (let i = 0; i < 3; i++) {
    const x0 = -0.46 + i * tw;
    m.profile([[0, 0], [tw, 0], [tw, 0.24]], 0.72, K('service'), tr([x0, 0.37, 0]));
    m.box(x0 + tw - 0.012, 0.38, 0, 0.012, 0.19, 0.64, P.glass, 0.6);
  }
  // chimney
  m.box(0.3, 0, -0.22, 0.13, 1.24, 0.13, P.brickD);
  m.box(0.3, 1.22, -0.22, 0.16, 0.08, 0.16, P.dark);
  m.box(0.3, 0.9, -0.22, 0.145, 0.04, 0.145, P.stoneL);
}

/** cargo of an entity: spichlerz, round granary on a stone ring with a steep thatched cone roof. */
function granary(m: ModelBuilder): void {
  m.cyl(0, 0, 0, 0.42, 0.41, 0.07, P.stoneD, 12);
  m.cyl(0, 0.07, 0, 0.36, 0.36, 0.5, 0xc29454, 12);
  m.cyl(0, 0.22, 0, 0.368, 0.368, 0.035, P.wood, 12).cyl(0, 0.44, 0, 0.368, 0.368, 0.035, P.wood, 12);
  m.box(0, 0.07, 0.355, 0.13, 0.24, 0.03, P.timber);
  m.box(0, 0.39, 0.355, 0.08, 0.08, 0.02, P.win, 1);
  m.cone(0, 0.55, 0, 0.47, 0.5, 0xd9b45a, 12);
  m.cyl(0, 1.04, 0, 0.03, 0.015, 0.06, P.timber, 5);
}

/** cargo of a schema: skład skrzyń, lean-to shed over stacked crates, more crates in the open yard. */
function crateShed(m: ModelBuilder): void {
  m.box(0, 0, -0.44, 0.92, 0.5, 0.03, P.woodG);
  for (const x of [-0.43, 0.43]) { m.box(x, 0, -0.44, 0.04, 0.56, 0.04, P.timber); m.box(x, 0, 0.0, 0.04, 0.42, 0.04, P.timber); }
  m.box(0, 0, -0.44, 0.04, 0.56, 0.04, P.timber);
  slope(m, 0, 0.98, -0.5, 0.08, 0.57, 0.42, 0.035, 0x8fa85e);
  const tones = [P.woodL, 0xa87b48, 0xc9a06a, 0x9c7040];
  const crate = (x: number, y: number, z: number, s: number, i: number) => {
    m.box(x, y, z, s, s, s, tones[i % tones.length]);
    m.box(x, y + s * 0.42, z, s * 1.02, s * 0.14, s * 1.02, P.wood);
  };
  // under the roof
  crate(-0.28, 0, -0.26, 0.22, 0); crate(-0.05, 0, -0.27, 0.22, 1); crate(-0.17, 0.22, -0.27, 0.2, 2);
  crate(0.22, 0, -0.25, 0.2, 3); crate(0.3, 0.2, -0.28, 0.16, 0);
  // the yard
  crate(-0.25, 0, 0.24, 0.2, 2); crate(-0.04, 0, 0.26, 0.2, 0); crate(-0.15, 0.2, 0.25, 0.18, 1);
  crate(0.28, 0, 0.3, 0.17, 3); crate(0.3, 0, 0.1, 0.13, 1);
  m.box(-0.15, 0.38, 0.25, 0.19, 0.012, 0.19, 0x3f6f9a); // tarp
}

/** repository: magazyn, long stone warehouse with a barrel roof and big doors, barrels outside. */
function warehouse(m: ModelBuilder): void {
  m.box(0, 0, 0, 0.98, 0.05, 0.66, P.stoneD);
  m.box(0, 0.05, 0, 0.92, 0.28, 0.6, 0xb5aa98);
  m.barrel(0, 0.33, 0, 0.96, 0.32, K('repository'), 12);
  for (const x of [-0.34, 0, 0.34]) m.barrel(x, 0.33, 0, 0.05, 0.335, 0x2c5268, 12);
  m.box(0, 0.05, 0.305, 0.3, 0.24, 0.02, P.dark);
  m.box(-0.08, 0.05, 0.318, 0.13, 0.23, 0.012, P.wood).box(0.08, 0.05, 0.318, 0.13, 0.23, 0.012, P.wood);
  m.windows(0, 0.2, 0, 0.92, 0.6, 4, 2, 0.06, 0.07, 'ewn');
  m.cyl(0.36, 0, 0.4, 0.055, 0.055, 0.12, P.wood, 8).cyl(0.43, 0, 0.36, 0.055, 0.055, 0.12, 0x7a5434, 8);
  m.cyl(0.39, 0.12, 0.38, 0.055, 0.055, 0.12, P.wood, 8);
}

/** integration: latarnia, tapering white lighthouse with red bands, a gallery and a glowing lamp room. */
function lighthouse(m: ModelBuilder): void {
  m.cyl(0, 0, 0, 0.44, 0.4, 0.06, P.stoneD, 9);
  m.box(0.27, 0.06, 0.2, 0.24, 0.2, 0.2, P.plaster).gable(0.27, 0.26, 0.2, 0.26, 0.24, 0.11, K('integration'), false);
  const y0 = 0.06, H = 1.5, rb = 0.25, rt = 0.16;
  const r = (y: number) => rb - ((rb - rt) * (y - y0)) / H;
  m.cyl(0, y0, 0, rb, rt, H, P.white, 12);
  for (const [a, b] of [[0.36, 0.58], [0.88, 1.1]]) m.cyl(0, a, 0, r(a) + 0.006, r(b) + 0.006, b - a, K('integration'), 12);
  m.box(0, 0.06, r(0.1) - 0.01, 0.08, 0.16, 0.04, P.dark);
  m.cyl(0, 1.56, 0, 0.25, 0.25, 0.04, P.iron, 12);
  m.cyl(0, 1.6, 0, 0.125, 0.125, 0.22, P.lamp, 10, 1);
  for (let i = 0; i < 6; i++) { const a = (i / 6) * Math.PI * 2; m.box(Math.sin(a) * 0.125, 1.6, Math.cos(a) * 0.125, 0.02, 0.22, 0.02, P.iron); }
  m.cone(0, 1.82, 0, 0.17, 0.22, K('integration'), 10);
  m.cyl(0, 2.04, 0, 0.02, 0.01, 0.06, P.iron, 5);
}

/** job: młyn, tapering windmill tower with a cap; the sails are a separate animated mesh (see sailsGeometry). */
export const MILL_HUB: V3 = [0, 1.0, 0.27];
export const MILL_SAIL = 0.48;
function windmill(m: ModelBuilder): void {
  m.cyl(0, 0, 0, 0.32, 0.31, 0.06, P.stoneD, 8);
  m.cyl(0, 0.06, 0, 0.28, 0.19, 0.92, 0xece4d2, 8);
  m.box(0, 0.06, 0.255, 0.1, 0.18, 0.03, P.timber);
  m.box(0, 0.5, 0.22, 0.06, 0.08, 0.03, P.win, 1).box(0, 0.32, -0.25, 0.06, 0.08, 0.03, P.win, 1);
  m.cyl(0, 0.94, 0, 0.215, 0.2, 0.05, P.timber, 8);
  m.cone(0, 0.98, 0, 0.22, 0.24, K('job'), 8);
  m.box(MILL_HUB[0], MILL_HUB[1] - 0.04, 0.17, 0.07, 0.08, 0.18, P.timber);
}

/** Sails in the hub frame (rotate about local Z). */
export function sailsGeometry(): THREE.BufferGeometry {
  const m = new ModelBuilder();
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2 + Math.PI / 4;
    const rot = (p: V3, s: V3, color: number) => m.add(new THREE.BoxGeometry(...s), color,
      new THREE.Matrix4().makeRotationZ(a).multiply(tr(p)));
    rot([0, MILL_SAIL / 2, 0], [0.026, MILL_SAIL, 0.026], P.timber);
    rot([0.065, MILL_SAIL * 0.58, 0.012], [0.12, MILL_SAIL * 0.78, 0.01], 0xe3d8bf);
  }
  m.disc(0, 0, 0.01, 0.04, 0.04, P.timber);
  return m.build();
}

/** security: strażnica, slender square stone tower with a corbelled parapet, battlements, slits and a banner. */
function watchtower(m: ModelBuilder): void {
  m.box(0, 0, 0, 0.6, 0.08, 0.6, P.stoneD);
  m.box(0, 0.08, 0, 0.46, 1.36, 0.46, 0x8d877d);
  m.box(0, 1.38, 0, 0.6, 0.14, 0.6, P.stone);
  m.box(0, 1.3, 0, 0.52, 0.08, 0.52, P.stoneD);
  m.merlons(0, 1.52, 0, 0.6, 0.6, 3, 0.13, 0.17, P.stone);
  m.windows(0, 0.62, 0, 0.46, 0.46, 1, 1, 0.04, 0.16, 'nwe');
  m.windows(0, 1.05, 0, 0.46, 0.46, 1, 1, 0.04, 0.16);
  m.box(0, 0.08, 0.232, 0.12, 0.2, 0.02, P.dark);
  // banner on the front face
  m.box(0, 0.62, 0.236, 0.22, 0.48, 0.014, K('security'));
  m.profile([[-0.11, 0], [0.11, 0], [0, -0.08]], 0.014, K('security'), tr([0, 0.62, 0.236]));
  m.box(0, 0.86, 0.245, 0.08, 0.08, 0.008, P.gold);
}

/** config: ratusz, long town hall under a slate roof with a central clock tower (clock faces on all sides). */
function townHall(m: ModelBuilder): void {
  m.box(0, 0, 0, 0.96, 0.05, 0.66, P.stoneD);
  m.box(0, 0.05, 0, 0.92, 0.42, 0.6, P.plaster);
  for (let i = 0; i < 6; i++) m.box(-0.45 + i * 0.18, 0.05, 0.305, 0.03, 0.42, 0.012, P.timber);
  m.box(0, 0.26, 0.305, 0.92, 0.03, 0.012, P.timber);
  m.windows(0, 0.3, 0, 0.92, 0.6, 5, 3, 0.07, 0.1, 'swen');
  arch(m, 0, 0.05, 0.312, 0.14, 0.2);
  m.gable(0, 0.47, 0, 0.98, 0.68, 0.26, K('config'), true);
  // clock tower
  m.box(0, 0.47, 0, 0.24, 0.73, 0.24, P.plaster);
  m.box(0, 1.16, 0, 0.28, 0.04, 0.28, P.timber);
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2, ox = Math.sin(a) * 0.122, oz = Math.cos(a) * 0.122;
    m.disc(ox, 1.0, oz, 0.085, 0.02, 0xf6f0dc, a, 0.5);
    const hx = Math.sin(a) * 0.134, hz = Math.cos(a) * 0.134;
    m.box(hx, 1.0, hz, 0.014, 0.06, 0.006, P.dark, 0, a);
    m.add(new THREE.BoxGeometry(0.05, 0.012, 0.006), P.dark, tr([hx + Math.cos(a) * 0.02, 1.0, hz - Math.sin(a) * 0.02], [0, a, 0]));
  }
  m.pyramid(0, 1.2, 0, 0.3, 0.3, 0.3, K('config'));
}

/** entry: zamek, massive keep with battlements, four round corner turrets with cone roofs and a banner. */
function keep(m: ModelBuilder): void {
  m.box(0, 0, 0, 0.84, 0.06, 0.84, P.stoneD);
  m.box(0, 0.06, 0, 0.7, 0.96, 0.7, 0xc4b9a4);
  m.merlons(0, 1.02, 0, 0.7, 0.7, 4, 0.1, 0.12, 0xc4b9a4);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    m.cyl(sx * 0.36, 0, sz * 0.36, 0.13, 0.12, 1.16, 0xb3a891, 10);
    m.cone(sx * 0.36, 1.16, sz * 0.36, 0.155, 0.3, 0x9b3a2e, 10);
  }
  arch(m, 0, 0.06, 0.355, 0.2, 0.3);
  m.box(0, 0.36, 0.356, 0.24, 0.03, 0.012, P.stoneD);
  m.windows(0, 0.55, 0, 0.7, 0.7, 2, 2, 0.05, 0.12);
  m.windows(0, 0.8, 0, 0.7, 0.7, 3, 3, 0.04, 0.1);
  flag(m, 0, 0, 1.02, 0.76, K('entry'), 0.26, 0.16);
}

/** util: szopa, small plank shed with a lean-to roof, a workbench, a chopping block and a barrel. */
function toolShed(m: ModelBuilder): void {
  m.box(-0.08, 0, -0.1, 0.6, 0.32, 0.44, P.woodG);
  for (let i = 0; i < 7; i++) m.box(-0.36 + i * 0.09, 0, 0.122, 0.012, 0.32, 0.012, 0x6c5a45);
  m.box(-0.16, 0, 0.126, 0.14, 0.24, 0.012, P.dark);
  slope(m, -0.08, 0.7, -0.38, 0.2, 0.46, 0.33, 0.03, K('util'));
  // workbench with a saw
  m.box(0.3, 0.13, 0.28, 0.26, 0.03, 0.12, P.wood);
  for (const x of [0.19, 0.41]) m.box(x, 0, 0.28, 0.025, 0.13, 0.1, P.timber);
  m.box(0.3, 0.16, 0.28, 0.14, 0.04, 0.005, 0xc8ccd0);
  // chopping block, barrel
  m.cyl(0.06, 0, 0.34, 0.06, 0.06, 0.08, 0x7a5434, 7);
  m.box(0.08, 0.08, 0.34, 0.012, 0.012, 0.12, P.timber, 0, 0.6);
  m.cyl(0.36, 0, -0.2, 0.07, 0.07, 0.16, P.wood, 8);
}

/** page: gospoda, two-storey half-timbered inn with a jettied upper floor, a steep roof and a hanging signboard. */
function inn(m: ModelBuilder): void {
  m.box(0, 0, -0.04, 0.82, 0.3, 0.62, P.stoneL);
  m.box(0, 0.3, -0.04, 0.88, 0.3, 0.68, P.plaster);
  for (let i = 0; i < 6; i++) {
    const x = -0.43 + i * 0.172;
    m.box(x, 0.3, 0.302, 0.025, 0.3, 0.012, P.timber).box(x, 0.3, -0.382, 0.025, 0.3, 0.012, P.timber);
  }
  m.box(0, 0.3, 0.302, 0.88, 0.025, 0.014, P.timber).box(0, 0.575, 0.302, 0.88, 0.025, 0.014, P.timber);
  m.windows(0, 0.38, -0.04, 0.88, 0.68, 4, 3, 0.07, 0.11, 'swen');
  m.windows(0.1, 0.08, -0.04, 0.6, 0.62, 3, 2, 0.08, 0.12, 's');
  m.box(-0.3, 0, 0.276, 0.13, 0.22, 0.012, P.timber);
  m.gable(0, 0.6, -0.04, 0.94, 0.78, 0.38, K('page'), true);
  m.box(-0.26, 0.7, -0.14, 0.1, 0.32, 0.1, P.brickD);
  // signboard on an iron bracket sticking out of the front
  m.box(0.3, 0.5, 0.36, 0.02, 0.02, 0.14, P.iron);
  m.box(0.3, 0.29, 0.43, 0.22, 0.18, 0.02, 0xe2b13c);
  m.box(0.3, 0.29, 0.441, 0.16, 0.12, 0.006, 0x8a3a24);
  for (const x of [0.22, 0.38]) m.box(x, 0.47, 0.43, 0.008, 0.035, 0.008, P.iron);
  m.cyl(-0.12, 0, 0.4, 0.05, 0.05, 0.1, P.wood, 8);
}

/** component: kram, market stall with a striped sloping awning, a counter with goods and a cloth back wall. */
function stall(m: ModelBuilder): void {
  m.box(0, 0, 0.1, 0.8, 0.22, 0.3, 0x9a6a3e);
  m.box(0, 0.22, 0.1, 0.84, 0.025, 0.34, P.woodL);
  m.box(0, 0, -0.22, 0.82, 0.5, 0.025, P.cloth);
  for (const x of [-0.41, 0.41]) { m.box(x, 0, -0.22, 0.03, 0.58, 0.03, P.timber); m.box(x, 0, 0.4, 0.03, 0.45, 0.03, P.timber); }
  const n = 7, sw = 0.92 / n;
  for (let i = 0; i < n; i++) {
    const x = -0.46 + sw * (i + 0.5), c = i % 2 ? P.white : K('component');
    slope(m, x, sw + 0.002, -0.26, 0.46, 0.6, 0.44, 0.02, c);
    m.box(x, 0.37, 0.46, sw, 0.07, 0.012, c);
  }
  const goods = [0xc0392b, 0xe0a030, 0x6a9a3a, 0xc0392b, 0x8e5aa8, 0xe0a030];
  goods.forEach((c, i) => m.box(-0.3 + i * 0.12, 0.245, 0.1 + (i % 2) * 0.06, 0.08, 0.06, 0.08, c));
  m.cyl(0.28, 0, 0.38, 0.06, 0.05, 0.09, P.woodL, 8);
}

/** layout: kościół, white nave with an apse and a front tower with bell openings and a tall slate spire. */
function church(m: ModelBuilder): void {
  m.box(0, 0, -0.06, 0.44, 0.44, 0.5, 0xeee6d6);
  m.gable(0, 0.44, -0.06, 0.54, 0.52, 0.32, K('layout'), false);
  m.cyl(0, 0, -0.3, 0.19, 0.19, 0.38, 0xe6dccb, 10).cone(0, 0.38, -0.3, 0.21, 0.2, K('layout'), 10);
  m.windows(0, 0.16, -0.06, 0.44, 0.5, 1, 3, 0.05, 0.18, 'ew');
  m.box(0, 0, 0.3, 0.28, 1.2, 0.28, 0xd8d0c0);
  m.box(0, 1.18, 0.3, 0.32, 0.05, 0.32, P.stoneD);
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    m.box(Math.sin(a) * 0.141, 0.94, 0.3 + Math.cos(a) * 0.141, 0.1, 0.18, 0.012, P.dark, 0, a);
  }
  m.disc(0, 0.62, 0.445, 0.06, 0.012, P.win, 0, 1);
  arch(m, 0, 0, 0.445, 0.12, 0.22);
  m.cone(0, 1.23, 0.3, 0.19, 0.82, K('layout'), 8);
}

/** hook: kuźnia, low dark smithy with an open forge lean-to, a glowing hearth, an anvil and a stout chimney. */
export const SMITHY_SMOKE: V3 = [0.36, 0.88, 0.0];
function smithy(m: ModelBuilder): void {
  m.box(-0.1, 0, -0.12, 0.6, 0.32, 0.5, 0x8a7564);
  for (const x of [-0.39, 0.19]) m.box(x, 0, 0.132, 0.03, 0.32, 0.012, P.timber);
  m.box(-0.2, 0, 0.132, 0.12, 0.22, 0.012, P.dark);
  m.windows(-0.1, 0.16, -0.12, 0.6, 0.5, 2, 2, 0.06, 0.08, 'w');
  m.gable(-0.1, 0.32, -0.12, 0.68, 0.58, 0.22, K('hook'), true);
  for (const [x, z] of [[0.46, 0.42], [0.46, 0.12]]) m.box(x, 0, z, 0.03, 0.34, 0.03, P.timber);
  slope(m, 0.29, 0.38, 0.06, 0.46, 0.4, 0.32, 0.025, 0x5a4a40);
  m.box(0.34, 0, 0.18, 0.2, 0.14, 0.18, P.stoneD);
  m.box(0.34, 0.14, 0.18, 0.15, 0.025, 0.13, 0xff7a24, 1);
  m.box(0.36, 0, 0.0, 0.15, 0.86, 0.15, P.stoneD);
  m.box(0.36, 0.8, 0.0, 0.17, 0.06, 0.17, P.dark);
  m.box(0.06, 0, 0.32, 0.06, 0.09, 0.05, P.iron).box(0.06, 0.09, 0.32, 0.15, 0.04, 0.06, P.iron);
}

/** store: skarbiec, squat heavy stone vault with corner pilasters and a green copper dome. */
function vault(m: ModelBuilder): void {
  m.box(0, 0, 0, 0.88, 0.05, 0.88, P.stoneD);
  m.box(0, 0.05, 0, 0.76, 0.32, 0.76, 0x9a9286);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) m.box(sx * 0.36, 0.05, sz * 0.36, 0.1, 0.34, 0.1, P.stoneL);
  m.box(0, 0.37, 0, 0.8, 0.04, 0.8, P.stoneL);
  m.cyl(0, 0.41, 0, 0.3, 0.3, 0.07, P.stoneL, 12);
  m.dome(0, 0.48, 0, 0.3, K('store'));
  m.cyl(0, 0.77, 0, 0.05, 0.05, 0.07, P.stoneL, 6);
  m.add(new THREE.SphereGeometry(0.045, 8, 4), P.gold, tr([0, 0.86, 0]));
  m.box(0, 0.05, 0.385, 0.16, 0.22, 0.02, P.iron);
  for (const y of [0.1, 0.2]) m.box(0, 0.05 + y, 0.396, 0.16, 0.02, 0.006, P.gold);
}

/** client: wozownia, wide barn with an open gate and a loaded cart (crate and sack, like the carts on the roads). */
function cartDepot(m: ModelBuilder): void {
  m.box(0, 0, -0.18, 0.86, 0.34, 0.5, 0x9a6b45);
  m.gable(0, 0.34, -0.18, 0.92, 0.58, 0.3, K('client'), true);
  m.box(0, 0, 0.072, 0.42, 0.28, 0.012, P.dark);
  m.box(-0.29, 0, 0.12, 0.2, 0.27, 0.02, 0x4c6f34, 0, -0.9).box(0.29, 0, 0.12, 0.2, 0.27, 0.02, 0x4c6f34, 0, 0.9);
  m.windows(0, 0.2, -0.18, 0.86, 0.5, 2, 2, 0.06, 0.07, 'ew');
  // the cart
  const cz = 0.33;
  m.box(0.04, 0.09, cz, 0.36, 0.04, 0.2, P.woodL);
  for (const z of [cz - 0.1, cz + 0.1]) m.box(0.04, 0.13, z, 0.36, 0.05, 0.012, P.wood);
  for (const z of [cz - 0.115, cz + 0.115]) m.disc(0.02, 0.08, z, 0.08, 0.03, P.timber, 0, 0, 10);
  for (const z of [cz - 0.06, cz + 0.06]) m.box(0.32, 0.09, z, 0.22, 0.02, 0.02, P.timber);
  m.box(-0.04, 0.13, cz, 0.12, 0.1, 0.12, 0xf0a830);
  m.add(new THREE.SphereGeometry(0.065, 7, 4), 0x2bb3a0, tr([0.11, 0.18, cz], [0, 0, 0], [1, 0.75, 1]));
}

/** cargo of a type: biblioteka, classical library on a podium with a portico of columns and a pediment. */
function library(m: ModelBuilder): void {
  m.box(0, 0, 0, 0.92, 0.05, 0.76, P.stoneD);
  m.box(0, 0.05, 0.02, 0.86, 0.05, 0.7, P.stoneL);
  m.box(0, 0.1, -0.1, 0.78, 0.4, 0.46, 0xe2d8c2);
  m.windows(0, 0.18, -0.1, 0.78, 0.46, 0, 3, 0.06, 0.22, 'ew');
  for (let i = 0; i < 5; i++) m.cyl(-0.32 + i * 0.16, 0.1, 0.27, 0.035, 0.032, 0.36, 0xf3eddf, 8);
  m.box(0, 0.1, 0.132, 0.2, 0.26, 0.012, P.dark);
  m.box(0, 0.46, 0.08, 0.84, 0.06, 0.62, 0xd9cfb8);
  m.gable(0, 0.52, 0.06, 0.66, 0.86, 0.22, 0x7a2e45, false);
  m.profile([[-0.36, 0], [0.36, 0], [0, 0.17]], 0.01, 0xe9e1cf, tr([0, 0.54, 0.395]));
  m.box(0, 0.72, 0.39, 0.05, 0.1, 0.03, 0xe9e1cf);
}

/** infra: studnia, stone well on a round paving with two posts, a winch, a small roof, a bucket and a trough. */
function well(m: ModelBuilder): void {
  m.cyl(0, 0, 0, 0.44, 0.44, 0.025, P.stoneL, 14);
  m.cyl(0, 0.025, 0, 0.21, 0.21, 0.2, 0x8f8a80, 10);
  m.cyl(0, 0.2, 0, 0.165, 0.165, 0.03, P.water, 10, 0.3);
  for (const x of [-0.18, 0.18]) m.box(x, 0.2, 0, 0.045, 0.36, 0.045, P.timber);
  m.add(new THREE.CylinderGeometry(0.025, 0.025, 0.44, 6).rotateZ(Math.PI / 2), P.wood, tr([0, 0.46, 0]));
  m.box(0.24, 0.42, 0.04, 0.012, 0.012, 0.1, P.iron);
  m.box(0, 0.32, 0, 0.006, 0.14, 0.006, 0x9a8a70);
  m.cyl(0, 0.27, 0, 0.04, 0.035, 0.06, P.wood, 8);
  m.gable(0, 0.54, 0, 0.5, 0.36, 0.12, K('infra'), true);
  m.box(0.23, 0.025, 0.3, 0.26, 0.08, 0.1, P.wood).box(0.23, 0.08, 0.3, 0.22, 0.03, 0.07, P.water, 0.2);
}

/** other: dom, plain cottage with a terracotta roof, a door, two windows and a chimney. */
function house(m: ModelBuilder): void {
  m.box(0, 0, -0.02, 0.7, 0.42, 0.56, 0xe8dcc4);
  m.box(0, 0, -0.02, 0.72, 0.05, 0.58, P.stoneD);
  m.box(-0.12, 0, 0.265, 0.12, 0.22, 0.012, P.timber);
  m.windows(0.06, 0.2, -0.02, 0.5, 0.56, 2, 2, 0.08, 0.1, 'swe');
  m.gable(0, 0.42, -0.02, 0.78, 0.66, 0.3, P.terracotta, true);
  m.box(0.2, 0.5, -0.12, 0.09, 0.3, 0.09, P.brickD);
}

const BUILDERS: Record<BuildingKind, (m: ModelBuilder) => void> = {
  controller: customs, service: factory, repository: warehouse,
  integration: lighthouse, job: windmill, security: watchtower, config: townHall, entry: keep, util: toolShed,
  page: inn, component: stall, layout: church, hook: smithy, store: vault, client: cartDepot,
  infra: well, other: house,
};

/** Merged geometry of one kind's model in its unit footprint. */
export function modelGeometry(kind: BuildingKind): THREE.BufferGeometry {
  const m = new ModelBuilder();
  (BUILDERS[kind] ?? BUILDERS.other)(m);
  return m.build();
}

/** Smoke emitters (chimney tops) in model coordinates, per kind. */
export const SMOKE: Partial<Record<BuildingKind, V3>> = { service: FACTORY_SMOKE, hook: SMITHY_SMOKE };

const CARGO: Record<ShapeKind, (m: ModelBuilder) => void> = { entity: granary, schema: crateShed, type: library };

/**
 * Cargo icon of a data shape kind (the retired data buildings, now loads on carts): entity = granary, schema = crates,
 * type = library. Unit footprint like the building models.
 */
export function cargoGeometry(kind: ShapeKind): THREE.BufferGeometry {
  const m = new ModelBuilder();
  (CARGO[kind] ?? crateShed)(m);
  return m.build();
}

// ---- annexes of a homestead (docs/contract.md, "Homesteads") ------------------------------------------------------
// Unit footprint like the buildings, front facing +z. The garden is stretched over its plot (long side along x); the
// others are scaled uniformly (logic/homestead.ts, annexPlacement).

/** stories: ogródek, a low picket fence with a little gate towards the house, grass inside, tufts in the corners. The beds are a separate instanced mesh (one per story). */
function garden(m: ModelBuilder): void {
  m.box(0, 0, 0, 0.98, 0.02, 0.96, 0x93b765);
  const posts = (x0: number, z0: number, x1: number, z1: number, n: number, skip?: (t: number) => boolean) => {
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      if (skip?.(t)) continue;
      m.box(x0 + (x1 - x0) * t, 0, z0 + (z1 - z0) * t, 0.022, 0.24, 0.03, 0xe8dcc0);
    }
  };
  const rail = (x: number, z: number, w: number, d: number) => { for (const y of [0.08, 0.17]) m.box(x, y, z, w, 0.025, d, 0xd6c7a6); };
  // south, east and west sides whole; the north side (towards the house) has a gate in the middle
  posts(-0.48, 0.47, 0.48, 0.47, 12); rail(0, 0.47, 0.96, 0.012);
  posts(-0.48, -0.47, -0.48, 0.47, 6); rail(-0.48, 0, 0.012, 0.94);
  posts(0.48, -0.47, 0.48, 0.47, 6); rail(0.48, 0, 0.012, 0.94);
  posts(-0.48, -0.47, 0.48, -0.47, 12, (t) => t > 0.4 && t < 0.6);
  rail(-0.29, -0.47, 0.38, 0.012); rail(0.29, -0.47, 0.38, 0.012);
  // tufts of green in the corners
  for (const [x, z] of [[-0.42, -0.4], [0.42, 0.4], [0.42, -0.4], [-0.42, 0.4]] as const) {
    m.add(new THREE.IcosahedronGeometry(0.05, 0), 0x4f8a3c, tr([x, 0.066, z], [0, 0, 0], [1, 1.3, 1]));
  }
  m.cone(-0.12, 0.02, -0.4, 0.035, 0.09, 0x5f9a3c, 5).cone(0.12, 0.02, -0.4, 0.035, 0.09, 0x5f9a3c, 5);
}

/** One garden bed (unit box): a dark soil mound with three rows of green on top. Scaled to the bed's rectangle. */
export function bedGeometry(): THREE.BufferGeometry {
  const m = new ModelBuilder();
  m.box(0, 0, 0, 1, 0.55, 1, 0x7a5534);
  for (const z of [-0.3, 0, 0.3]) m.box(0, 0.55, z, 0.86, 0.4, 0.17, 0x5c9a3a);
  for (const x of [-0.3, 0.05, 0.36]) m.add(new THREE.IcosahedronGeometry(0.12, 0), 0x7cb848, tr([x, 0.95, 0.3 - Math.abs(x)], [0, 0, 0], [1, 0.8, 1]));
  return m.build();
}

/** tests: strażnica, a slim wooden watchtower on four stilts with a cabin, a pointed roof and a green flag. */
function testTower(m: ModelBuilder): void {
  m.box(0, 0, 0, 0.56, 0.06, 0.56, P.stoneD);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) m.box(sx * 0.18, 0.06, sz * 0.18, 0.05, 1.08, 0.05, P.timber);
  for (const y of [0.35, 0.75]) { m.box(0, y, 0.18, 0.36, 0.03, 0.03, P.wood); m.box(0, y, -0.18, 0.36, 0.03, 0.03, P.wood); m.box(0.18, y, 0, 0.03, 0.03, 0.36, P.wood); m.box(-0.18, y, 0, 0.03, 0.03, 0.36, P.wood); }
  m.box(0, 1.12, 0, 0.5, 0.04, 0.5, P.woodL);
  m.box(0, 1.16, 0, 0.4, 0.26, 0.4, P.woodG);
  m.box(0, 1.24, 0.205, 0.2, 0.09, 0.01, P.win, 1);
  m.pyramid(0, 1.42, 0, 0.52, 0.52, 0.3, P.terracotta);
  m.cyl(0, 1.66, 0, 0.012, 0.012, 0.42, P.timber, 5);
  m.box(0.1, 1.92, 0, 0.18, 0.12, 0.012, 0x2f9a4a);
}

/** styles: farbiarnia, three open dye vats (red, blue, yellow) on a stone slab, a stirring paddle in one. */
function dyeVats(m: ModelBuilder): void {
  m.box(0, 0, 0, 0.9, 0.04, 0.8, P.stoneL);
  const vat = (x: number, z: number, c: number) => {
    m.cyl(x, 0.04, z, 0.17, 0.19, 0.28, P.wood, 10);
    m.cyl(x, 0.12, z, 0.195, 0.195, 0.025, P.iron, 10).cyl(x, 0.26, z, 0.183, 0.183, 0.025, P.iron, 10);
    m.cyl(x, 0.318, z, 0.145, 0.145, 0.012, c, 10, 0.2);
  };
  vat(-0.22, 0.12, 0xc0392b); vat(0.22, 0.12, 0x2f6fb0); vat(0, -0.22, 0xe0b020);
  m.add(new THREE.BoxGeometry(0.02, 0.4, 0.02), P.timber, tr([0.26, 0.42, 0.1], [0.3, 0, 0.35]));
}

/** fixtures: skrzynie, crates stacked on a pallet, a tarp over the top one. */
function crateStack(m: ModelBuilder): void {
  m.box(0, 0, 0, 0.86, 0.05, 0.7, P.woodG);
  const tones = [P.woodL, 0xa87b48, 0xc9a06a, 0x9c7040];
  const crate = (x: number, y: number, z: number, s: number, i: number) => {
    m.box(x, y, z, s, s, s, tones[i % tones.length]);
    m.box(x, y + s * 0.42, z, s * 1.02, s * 0.14, s * 1.02, P.wood);
  };
  crate(-0.2, 0.05, 0.05, 0.32, 0); crate(0.18, 0.05, 0.08, 0.3, 1); crate(-0.02, 0.37, 0.06, 0.28, 2); crate(0.22, 0.05, -0.22, 0.2, 3);
  m.box(-0.02, 0.65, 0.06, 0.29, 0.012, 0.29, 0x3f6f9a);
}

/** docs: tablica, a notice board on two posts under a little roof, white sheets pinned to it. */
function noticeBoard(m: ModelBuilder): void {
  for (const x of [-0.3, 0.3]) m.box(x, 0, 0, 0.05, 0.72, 0.05, P.timber);
  m.box(0, 0.26, 0, 0.66, 0.36, 0.04, P.wood);
  m.box(0, 0.28, 0.022, 0.6, 0.32, 0.01, 0xc9a06a);
  for (const [x, y, w, hh] of [[-0.18, 0.4, 0.14, 0.16], [0.02, 0.36, 0.16, 0.2], [0.2, 0.42, 0.12, 0.12], [0.18, 0.3, 0.12, 0.1], [-0.16, 0.3, 0.12, 0.08]] as const) {
    m.box(x, y - hh / 2, 0.03, w, hh, 0.006, 0xf6f2e6);
  }
  m.gable(0, 0.7, 0, 0.78, 0.16, 0.1, P.slate, true);
}

/** index: szyld, a signpost by the door with two pointing boards. */
function signpost(m: ModelBuilder): void {
  m.box(0, 0, 0, 0.16, 0.04, 0.16, P.stoneD);
  m.box(0, 0.04, 0, 0.05, 0.82, 0.05, P.timber);
  m.profile([[-0.02, 0], [0.3, 0], [0.38, 0.06], [0.3, 0.12], [-0.02, 0.12]], 0.025, 0xe2b13c, tr([0, 0.6, 0]));
  m.profile([[0.02, 0], [-0.3, 0], [-0.38, 0.06], [-0.3, 0.12], [0.02, 0.12]], 0.025, 0xd8ccb0, tr([0, 0.44, 0]));
  m.cone(0, 0.86, 0, 0.045, 0.06, P.timber, 5);
}

const ANNEX_BUILDERS: Record<AnnexKind, (m: ModelBuilder) => void> = {
  stories: garden, tests: testTower, styles: dyeVats, fixtures: crateStack, docs: noticeBoard, index: signpost,
};

/** Height of each annex model as a multiple of its vertical scale (kept in sync with the geometry by tests/models.test.ts). */
export const ANNEX_TOP: Record<AnnexKind, number> = { stories: 0.25, tests: 2.08, styles: 0.6, fixtures: 0.66, docs: 0.8, index: 0.92 };

/** Merged geometry of one annex kind's model in its unit footprint. */
export function annexGeometry(kind: AnnexKind): THREE.BufferGeometry {
  const m = new ModelBuilder();
  ANNEX_BUILDERS[kind](m);
  return m.build();
}
