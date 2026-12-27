// Land and water: the sea, islands (grass top, a beach that slopes under the water, a soft surf line), the river with
// a slowly drifting current, and the greenery (instanced trees on open land, bushes between estates).
import * as THREE from 'three';
import type { World } from '../types';
import type { Theme } from './theme';
import { offsetRing } from '../logic/coast';
import { dedupePts, polyLength, ribbonEdges, type XZ } from '../logic/polyline';
import { placeGreenery } from '../logic/greenery';
import { setTRS, unitCone, unitCylinder } from './geometries';
import { WATER_Y } from './levels';

const BEACH = 2.6;

export class TerrainLayer {
  group = new THREE.Group();
  private keep: { dispose(): void }[] = [];
  private current: THREE.Texture | null = null;

  /** `roads`: centre lines with widths that the greenery keeps clear of. */
  constructor(world: World, theme: Theme, roads: { points: XZ[]; width: number }[]) {
    const b = world.bounds;
    const cx = (b.minX + b.maxX) / 2, cz = (b.minZ + b.maxZ) / 2;
    const span = Math.max(b.maxX - b.minX, b.maxZ - b.minZ, 100);
    const sea = new THREE.Mesh(this.k(new THREE.PlaneGeometry(span * 8, span * 8).rotateX(-Math.PI / 2)), this.k(new THREE.MeshLambertMaterial({ color: theme.water })));
    sea.position.set(cx, WATER_Y, cz);
    sea.name = 'water';
    sea.raycast = () => {};
    this.group.add(sea, this.land(world, theme), this.surf(world, theme));
    const river = this.river(world, theme);
    if (river) this.group.add(river);
    this.group.add(this.greenery(world, theme, roads));
  }

  private k<T extends { dispose(): void }>(x: T): T { this.keep.push(x); return x; }

  /** Grass tops and beaches of every island in one mesh with vertex colours. */
  private land(world: World, theme: Theme): THREE.Mesh {
    const pos: number[] = [], col: number[] = [];
    const c = new THREE.Color();
    const push = (x: number, y: number, z: number, hex: number) => { pos.push(x, y, z); c.setHex(hex); col.push(c.r, c.g, c.b); };
    for (const isl of world.terrain.islands) {
      const coast = dedupePts(isl.outline);
      if (coast.length < 3) continue;
      const inner = offsetRing(coast, -BEACH), outer = offsetRing(coast, BEACH * 1.6);
      const tris = THREE.ShapeUtils.triangulateShape(inner.map(([x, z]) => new THREE.Vector2(x, z)), []);
      for (const t of tris) for (const i of t) push(inner[i][0], 0, inner[i][1], theme.ground);
      // beach: grass edge (y 0) to the coast line (just above the water) to under the water
      const band = (a: XZ[], ya: number, ca: number, bb: XZ[], yb: number, cb: number) => {
        for (let i = 0; i < a.length; i++) {
          const j = (i + 1) % a.length;
          push(a[i][0], ya, a[i][1], ca); push(bb[i][0], yb, bb[i][1], cb); push(bb[j][0], yb, bb[j][1], cb);
          push(a[i][0], ya, a[i][1], ca); push(bb[j][0], yb, bb[j][1], cb); push(a[j][0], ya, a[j][1], ca);
        }
      };
      band(inner, 0, theme.ground, coast, WATER_Y + 0.12, theme.sand);
      band(coast, WATER_Y + 0.12, theme.sand, outer, WATER_Y - 0.6, theme.sand);
    }
    // all faces up (the triangulation and the bands come in either order)
    for (let t = 0; t + 8 < pos.length; t += 9) {
      const ax = pos[t], az = pos[t + 2], bx = pos[t + 3], bz = pos[t + 5], cx = pos[t + 6], cz = pos[t + 8];
      if ((bz - az) * (cx - ax) - (bx - ax) * (cz - az) >= 0) continue;
      for (const k of [0, 1, 2]) { const v = pos[t + 3 + k]; pos[t + 3 + k] = pos[t + 6 + k]; pos[t + 6 + k] = v; }
      const ci = (t / 3) * 3;
      for (const k of [0, 1, 2]) { const v = col[ci + 3 + k]; col[ci + 3 + k] = col[ci + 6 + k]; col[ci + 6 + k] = v; }
    }
    const g = this.k(new THREE.BufferGeometry());
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, this.k(new THREE.MeshLambertMaterial({ vertexColors: true })));
    m.name = 'ground';
    return m;
  }

  /** A soft pale line on the water just off every coast. */
  private surf(world: World, theme: Theme): THREE.Mesh {
    const pos: number[] = [], alpha: number[] = [];
    for (const isl of world.terrain.islands) {
      const coast = dedupePts(isl.outline);
      if (coast.length < 3) continue;
      const a = offsetRing(coast, 0.6), b = offsetRing(coast, 3.4);
      for (let i = 0; i < a.length; i++) {
        const j = (i + 1) % a.length;
        pos.push(a[i][0], 0, a[i][1], b[i][0], 0, b[i][1], b[j][0], 0, b[j][1], a[i][0], 0, a[i][1], b[j][0], 0, b[j][1], a[j][0], 0, a[j][1]);
        alpha.push(0.55, 0, 0, 0.55, 0, 0.55);
      }
    }
    const g = this.k(new THREE.BufferGeometry());
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('alpha', new THREE.Float32BufferAttribute(alpha, 1));
    const mat = this.k(new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      uniforms: { color: { value: new THREE.Color(theme.foam) } },
      vertexShader: 'attribute float alpha; varying float vA; void main() { vA = alpha; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: 'uniform vec3 color; varying float vA; void main() { gl_FragColor = vec4(color, vA);\n#include <colorspace_fragment>\n}',
    }));
    const m = new THREE.Mesh(g, mat);
    m.position.y = WATER_Y + 0.04;
    m.renderOrder = 1;
    m.name = 'surf';
    m.raycast = () => {};
    return m;
  }

  /**
   * The river over land and sea (drawn above the land so a bank that overlaps it stays water), its ends fading into
   * the sea, with streaks of current drifting downstream.
   */
  private river(world: World, theme: Theme): THREE.Mesh | null {
    const r = world.terrain.river;
    const p = r ? dedupePts(r.points) : [];
    if (!r || p.length < 2) return null;
    const pos: number[] = [], uv: number[] = [], alpha: number[] = [];
    const len = polyLength(p);
    const ring = (w: number, y: number, a: number, v0: number, v1: number) => {
      const { left, right } = ribbonEdges(p, w);
      let s = 0;
      for (let i = 1; i < p.length; i++) {
        const s0 = s; s += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
        const fade = (q: number) => a * Math.min(1, q / 40, (len - q) / 40);
        pos.push(left[i - 1][0], y, left[i - 1][1], left[i][0], y, left[i][1], right[i][0], y, right[i][1]);
        pos.push(left[i - 1][0], y, left[i - 1][1], right[i][0], y, right[i][1], right[i - 1][0], y, right[i - 1][1]);
        uv.push(s0 / 24, v0, s / 24, v0, s / 24, v1, s0 / 24, v0, s / 24, v1, s0 / 24, v1);
        alpha.push(fade(s0), fade(s), fade(s), fade(s0), fade(s), fade(s0));
      }
    };
    // a muddy bank under the water's edge, then the water
    ring(r.width + 5, 0.006, 1, -1, -1);
    const bankEnd = pos.length / 3;
    ring(r.width, 0.012, 1, 0, 1);
    const g = this.k(new THREE.BufferGeometry());
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setAttribute('alpha', new THREE.Float32BufferAttribute(alpha, 1));
    g.addGroup(0, bankEnd, 0);
    g.addGroup(bankEnd, pos.length / 3 - bankEnd, 1);
    this.current = this.k(currentTexture());
    const shader = (water: boolean) => this.k(new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      uniforms: { color: { value: new THREE.Color(water ? theme.river : theme.sand) }, streak: { value: new THREE.Color(theme.current) },
        map: { value: this.current }, shift: { value: 0 } },
      vertexShader: 'attribute float alpha; varying float vA; varying vec2 vUv; void main() { vA = alpha; vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: water
        ? 'uniform vec3 color; uniform vec3 streak; uniform sampler2D map; uniform float shift; varying float vA; varying vec2 vUv;'
          + ' void main() { float t = texture2D(map, vec2(vUv.x - shift, vUv.y)).r; float edge = smoothstep(0.0, 0.12, vUv.y) * (1.0 - smoothstep(0.88, 1.0, vUv.y));'
          + ' gl_FragColor = vec4(mix(color, streak, t * 0.55 * edge), vA);\n#include <colorspace_fragment>\n}'
        : 'uniform vec3 color; varying float vA; void main() { gl_FragColor = vec4(color * 0.92, vA);\n#include <colorspace_fragment>\n}',
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    }));
    const m = new THREE.Mesh(g, [shader(false), shader(true)]);
    m.name = 'river';
    m.renderOrder = 1;
    m.raycast = () => {};
    m.userData.water = m.material;
    return m;
  }

  /** Drift the current downstream (call from the throttled decoration step; nothing to do without a river). */
  animate(t: number): boolean {
    const m = this.group.getObjectByName('river') as THREE.Mesh | undefined;
    if (!m) return false;
    const mats = m.material as THREE.ShaderMaterial[];
    mats[1].uniforms.shift.value = (t * 0.035) % 1;
    return true;
  }

  get animated(): boolean { return !!this.current; }

  private greenery(world: World, theme: Theme, roads: { points: XZ[]; width: number }[]): THREE.Group {
    const { trees, bushes } = placeGreenery({
      islands: world.terrain.islands, areas: world.areas, buildings: world.buildings, roads, river: world.terrain.river,
      clear: world.gates.map((g) => ({ x: g.x, z: g.z, r: 9 })),
    });
    const g = new THREE.Group();
    const n = Math.max(1, trees.length);
    const trunks = new THREE.InstancedMesh(this.k(unitCylinder(5)), this.k(new THREE.MeshLambertMaterial({ color: theme.trunk })), n);
    const crowns = new THREE.InstancedMesh(this.k(unitCone(6)), this.k(new THREE.MeshLambertMaterial({ color: theme.tree })), n);
    trees.forEach(({ x, z, s }, i) => {
      setTRS(trunks, i, x, 0, z, 0.45 * s, 1.5 * s, 0.45 * s);
      setTRS(crowns, i, x, 1.1 * s, z, 3 * s, 4.6 * s, 3 * s);
    });
    trunks.count = crowns.count = trees.length;
    const bush = new THREE.InstancedMesh(this.k(new THREE.IcosahedronGeometry(0.5, 0)), this.k(new THREE.MeshLambertMaterial({ color: theme.bush, flatShading: true })), Math.max(1, bushes.length));
    bushes.forEach(({ x, z, s }, i) => setTRS(bush, i, x, 0.2 + 0.35 * s, z, 1.7 * s, 1.2 * s, 1.7 * s, (x * 7 + z * 3) % 6));
    bush.count = bushes.length;
    for (const m of [trunks, crowns, bush]) { m.instanceMatrix.needsUpdate = true; m.computeBoundingSphere(); m.name = 'trees'; m.raycast = () => {}; this.k(m); }
    g.add(trunks, crowns, bush);
    return g;
  }

  dispose(): void { for (const d of this.keep) d.dispose(); }
}

/** Faint streaks of current: a tileable grey-scale canvas (u along the river, v across). */
function currentTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 64;
  const x = c.getContext('2d')!;
  x.fillStyle = '#000';
  x.fillRect(0, 0, 256, 64);
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  x.strokeStyle = '#fff';
  x.lineCap = 'round';
  for (let i = 0; i < 26; i++) {
    const y = 6 + rnd() * 52, x0 = rnd() * 256, l = 20 + rnd() * 60;
    x.globalAlpha = 0.25 + rnd() * 0.5;
    x.lineWidth = 1 + rnd() * 1.6;
    for (const off of [0, -256, 256]) { x.beginPath(); x.moveTo(x0 + off, y); x.lineTo(x0 + l + off, y + (rnd() - 0.5) * 2); x.stroke(); }
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}
