// Changes of a turn on the map: a coloured pad under every changed building and a round icon floating above it
// (✎ modified, ＋ added, − deleted, ↷ renamed), translucent ghost buildings on the server's provisional sites and a
// dashed arrow between the two ends of a rename across areas, and a soft ground halo in the change colour that keeps
// a minimum size on screen, so the footprint of a PR reads from the overview too. Five draw calls at most.
import * as THREE from 'three';
import type { Building } from '../types';
import { CHANGE_STYLE, SHOWN, type ChangeArrow, type ChangeMark } from '../logic/changes';
import { dashes, type XZ } from '../logic/polyline';
import { houseRect, modelTop } from '../logic/kinds';
import { ANNEX_TOP } from './models';
import { flatGeometry } from './flat';
import { setTRS, unitBox } from './geometries';
import { TILE_H } from './levels';

/** the smallest half-size of an icon in metres (close up it keeps ~22 px and stands above the roof, never over the house) */
const ICON = 0.55;

export class ChangeLayer {
  group = new THREE.Group();
  private pads: THREE.InstancedMesh;
  private ghosts: THREE.InstancedMesh;
  private icons: THREE.InstancedMesh;
  private halos: THREE.InstancedMesh;
  private cells: THREE.InstancedBufferAttribute;
  private arrows: THREE.Mesh | null = null;
  private arrowMat = new THREE.MeshBasicMaterial({ color: CHANGE_STYLE.renamed.color, transparent: true, opacity: 0.95, depthWrite: false, side: THREE.DoubleSide });
  private keep: { dispose(): void }[] = [];
  private key = '';
  private marks: ChangeMark[] = [];
  private arrowList: ChangeArrow[] = [];
  private byId = new Map<string, number>();
  /** paths whose icon and halo step back for an estate's badge (far view) */
  private hidden = new Set<string>();
  /** positions of the icons (for tests and the camera: where a change stands) */
  spots: { path: string; x: number; z: number }[] = [];
  /** the change each instance stands for: icons and ghosts by instance id, tinted annexes by `${buildingId}:${annex}` */
  private iconPaths: string[] = [];
  private iconAt: THREE.Vector3[] = [];
  private ghostPaths: string[] = [];
  private annexPaths = new Map<string, string>();

  constructor(private buildings: Building[], private cap = 400) {
    const box = this.k(unitBox());
    this.pads = new THREE.InstancedMesh(box, this.k(new THREE.MeshLambertMaterial({ color: 0xffffff })), cap);
    this.ghosts = new THREE.InstancedMesh(box, this.k(new THREE.MeshLambertMaterial({ color: 0xffffff, transparent: true, opacity: 0.55, depthWrite: false })), cap);
    const quad = this.k(new THREE.PlaneGeometry(1, 1));
    this.cells = new THREE.InstancedBufferAttribute(new Float32Array(cap), 1);
    quad.setAttribute('cell', this.cells);
    this.icons = new THREE.InstancedMesh(quad, this.k(iconMaterial()), cap);
    this.halos = new THREE.InstancedMesh(this.k(new THREE.CircleGeometry(1, 28).rotateX(-Math.PI / 2)), this.k(haloMaterial()), cap);
    for (const [m, name] of [[this.pads, 'change-pads'], [this.ghosts, 'change-ghosts'], [this.icons, 'change-icons'], [this.halos, 'change-halos']] as const) {
      m.count = 0;
      m.frustumCulled = false;
      // a ghost building is picked by a raycast (instanceId -> its change); icons are picked on screen (pickIcon)
      if (m !== this.ghosts) m.raycast = () => {};
      m.name = name;
      this.group.add(m);
      this.k(m);
    }
    this.ghosts.renderOrder = 3;
    this.halos.renderOrder = 2;
    this.icons.renderOrder = 7;
  }

  private k<T extends { dispose(): void }>(x: T): T { this.keep.push(x); return x; }

  /** Show these marks and arrows (empty lists clear the layer). */
  set(marks: ChangeMark[], arrows: ChangeArrow[], byId: Map<string, number>): void {
    const key = marks.map((m) => m.status + m.path + (m.buildingId ?? '')).join('|') + '#' + arrows.length;
    if (key === this.key) return;
    this.key = key;
    this.marks = marks; this.arrowList = arrows; this.byId = byId;
    this.build();
  }

  /** Paths whose icon and halo give way to a badge; true when that changed (the layer was rebuilt). */
  setHidden(paths: Set<string>): boolean {
    if (paths.size === this.hidden.size && [...paths].every((p) => this.hidden.has(p))) return false;
    this.hidden = paths;
    this.build();
    return true;
  }

  private build(): void {
    const marks = this.marks, arrows = this.arrowList, byId = this.byId;
    const c = new THREE.Color();
    let pads = 0, ghosts = 0, icons = 0, halos = 0;
    this.spots = [];
    this.iconPaths = []; this.iconAt = []; this.ghostPaths = []; this.annexPaths = new Map();
    for (const m of marks.slice(0, Math.floor(this.cap / 2))) {
      const style = CHANGE_STYLE[m.status], cell = SHOWN.indexOf(m.status);
      const off = this.hidden.has(m.path);
      const icon = (x: number, y: number, z: number) => {
        if (off) return;
        setTRS(this.icons, icons, x, y, z, 1, 1, 1);
        this.iconPaths[icons] = m.path;
        this.iconAt[icons] = new THREE.Vector3(x, y, z);
        this.cells.setX(icons++, cell);
        this.spots.push({ path: m.path, x, z });
      };
      const halo = (x: number, z: number, r: number) => {
        if (off) return;
        setTRS(this.halos, halos, x, TILE_H + 0.03, z, r, 1, r);
        this.halos.setColorAt(halos++, c.setHex(style.color));
      };
      const bi = m.buildingId ? byId.get(m.buildingId) : undefined;
      if (bi !== undefined) {
        const b = this.buildings[bi];
        halo(b.x + b.w / 2, b.z + b.d / 2, Math.max(b.w, b.d) * 0.75 + 1.5);
        // a homestead: a satellite's change sits on its annex, the main file's on the house (the garden stays as it is)
        const annex = m.annex ? (b.annexes ?? []).find((a) => a.kind === m.annex) : undefined;
        if (annex) this.annexPaths.set(`${b.id}:${annex.kind}`, m.path);
        const homestead = (b.annexes ?? []).length > 0;
        const r = annex ?? (homestead ? houseRect(b) : b), over = annex || homestead ? 0.5 : 2.2;
        setTRS(this.pads, pads, r.x + r.w / 2, TILE_H - 0.06, r.z + r.d / 2, r.w + over, 0.14, r.d + over);
        this.pads.setColorAt(pads++, c.setHex(style.color));
        const top = annex ? Math.min(annex.w, annex.d) * 0.9 * Math.min(ANNEX_TOP[annex.kind], 2.3) : modelTop(b);
        icon(r.x + r.w / 2, TILE_H + top + 0.7, r.z + r.d / 2);
      }
      if (m.ghost) {
        const g = m.ghost, h = 1.6 + g.size * 1.3;
        setTRS(this.ghosts, ghosts, g.x + g.w / 2, TILE_H, g.z + g.d / 2, g.w, h, g.d);
        this.ghostPaths[ghosts] = m.path;
        this.ghosts.setColorAt(ghosts++, c.setHex(style.color));
        setTRS(this.pads, pads, g.x + g.w / 2, TILE_H - 0.06, g.z + g.d / 2, g.w + 2.2, 0.14, g.d + 2.2);
        this.pads.setColorAt(pads++, c.setHex(style.color).lerp(new THREE.Color(0xffffff), 0.35));
        if (bi === undefined) { icon(g.x + g.w / 2, TILE_H + h + 0.7, g.z + g.d / 2); halo(g.x + g.w / 2, g.z + g.d / 2, Math.max(g.w, g.d) * 0.75 + 1.5); }
      }
    }
    this.pads.count = pads; this.ghosts.count = ghosts; this.icons.count = icons; this.halos.count = halos;
    for (const m of [this.pads, this.ghosts, this.icons, this.halos]) {
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
      m.visible = m.count > 0;
    }
    this.cells.needsUpdate = true;
    // the raycast tests the bounding sphere first: it must follow the instances
    this.ghosts.computeBoundingSphere();
    this.ghosts.computeBoundingBox();
    if (this.arrows) { this.group.remove(this.arrows); this.arrows.geometry.dispose(); this.arrows = null; }
    const tris: XZ[] = [];
    for (const a of arrows) tris.push(...arrowTris(a.from, a.to));
    if (tris.length) {
      this.arrows = new THREE.Mesh(flatGeometry(tris, TILE_H + 0.7), this.arrowMat);
      this.arrows.renderOrder = 6;
      this.arrows.raycast = () => {};
      this.group.add(this.arrows);
    }
  }

  /** The mesh of the ghost buildings (a pick target: `pathOfGhost` maps a hit to its change). */
  get ghostMesh(): THREE.InstancedMesh { return this.ghosts; }

  /** The change a ghost instance stands for. */
  pathOfGhost(hit: THREE.Intersection): string | null {
    return hit.object === this.ghosts && hit.instanceId !== undefined ? this.ghostPaths[hit.instanceId] ?? null : null;
  }

  /** The change of an icon instance (as drawn now; null past the drawn ones). */
  pathOfIcon(instanceId: number): string | null { return instanceId < this.icons.count ? this.iconPaths[instanceId] ?? null : null; }

  /** The change of a tinted annex (a satellite file changed by the turn), or null. */
  pathOfAnnex(buildingId: string, kind: string): string | null { return this.annexPaths.get(`${buildingId}:${kind}`) ?? null; }

  /**
   * The icon under a canvas pixel, computed the way the icon shader places it (a billboard of half-size s/2 whose
   * lower edge sits 0.55 s above its anchor, s = max(ICON, 0.024 x depth)), plus `slop` pixels for a finger. The
   * icons are drawn over everything (no depth test), so a hit here wins over whatever stands behind. The closest
   * to the pointer wins (relative to its size), then the nearer one.
   */
  pickIcon(camera: THREE.Camera, px: number, py: number, W: number, H: number, slop = 6): { path: string; instanceId: number } | null {
    if (!this.group.visible || !this.icons.visible || !this.icons.count) return null;
    camera.updateMatrixWorld();
    const view = camera.matrixWorldInverse, proj = camera.projectionMatrix;
    const world = this.group.matrixWorld;
    const v = new THREE.Vector3();
    let best: { path: string; instanceId: number } | null = null, score = Infinity;
    for (let i = 0; i < this.icons.count; i++) {
      const a = this.iconAt[i];
      if (!a) continue;
      v.copy(a).applyMatrix4(world).applyMatrix4(view);
      if (v.z >= -0.01) continue;
      const s = Math.max(ICON, -v.z * 0.024);
      v.y += s * 1.05;
      const depth = -v.z;
      v.applyMatrix4(proj);
      const sx = (v.x + 1) / 2 * W, sy = (1 - v.y) / 2 * H;
      // half the billboard in pixels: (s/2) projected at this depth
      const r = (s / 2) * proj.elements[5] / depth * (H / 2);
      const d = Math.hypot(px - sx, py - sy);
      if (d > r + slop) continue;
      const k = d / Math.max(1, r) + depth * 1e-6;
      if (k < score) { score = k; best = { path: this.iconPaths[i], instanceId: i }; }
    }
    return best;
  }

  dispose(): void {
    if (this.arrows) this.arrows.geometry.dispose();
    this.arrowMat.dispose();
    for (const d of this.keep) d.dispose();
  }
}

/** A dashed shaft and a head, from `a` to `b` (stopping short of both ends). */
export function arrowTris(a: XZ, b: XZ): XZ[] {
  const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz);
  if (l < 6) return [];
  const ux = dx / l, uz = dz / l, s: XZ = [a[0] + ux * 3, a[1] + uz * 3], e: XZ = [b[0] - ux * 4, b[1] - uz * 4];
  const head: XZ = [e[0] - ux * 3.2, e[1] - uz * 3.2], nx = -uz * 1.8, nz = ux * 1.8;
  return [...dashes([s, head], 2.2, 1.4, 0.7), [head[0] + nx, head[1] + nz], e, [head[0] - nx, head[1] - nz]];
}

/**
 * Soft discs on the ground in the instance colour. Close up they stay at their own radius and nearly invisible (the
 * pad and the tinted building carry the colour); further away they grow to keep about 2.2% of the camera distance and
 * become opaque enough to read as a coloured spot from the overview.
 */
function haloMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    vertexShader: `varying vec2 vP; varying float vA; varying vec3 vC;
      void main() {
        vec4 c = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        float base = length(instanceMatrix[0].xyz);
        vec4 cv = viewMatrix * c;
        float dist = length(cv.xyz);
        float s = max(base, dist * 0.022);
        vA = clamp((s / base - 1.2) * 0.6, 0.0, 0.72);
        vP = position.xz;
        vC = instanceColor;
        gl_Position = projectionMatrix * viewMatrix * vec4(c.xyz + vec3(position.x * s, 0.0, position.z * s), 1.0);
      }`,
    fragmentShader: `varying vec2 vP; varying float vA; varying vec3 vC;
      void main() {
        float r = length(vP);
        float a = vA * (1.0 - smoothstep(0.72, 1.0, r));
        if (a < 0.01) discard;
        gl_FragColor = vec4(vC, a);
#include <colorspace_fragment>
      }`,
  });
}

/** Billboard icons from a 4-cell atlas, at least ~22 px on screen whatever the distance. */
function iconMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true, depthTest: false, depthWrite: false,
    // no canvas outside a browser (tests): the icons are still placed and picked
    uniforms: { map: { value: typeof document === 'undefined' ? null : iconAtlas() }, size: { value: ICON } },
    vertexShader: `attribute float cell; varying vec2 vUv; uniform float size;
      void main() {
        vec4 mv = modelViewMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        float s = max(size, -mv.z * 0.024);
        // the badge's lower edge sits at its anchor (above the roof): it never covers the building it marks
        mv.xy += position.xy * s;
        mv.y += s * 1.05;
        vUv = vec2((uv.x + cell) * 0.25, uv.y);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `uniform sampler2D map; varying vec2 vUv;
      void main() { vec4 c = texture2D(map, vUv); if (c.a < 0.05) discard; gl_FragColor = c;
#include <colorspace_fragment>
      }`,
  });
}

/** Round badges in the four change colours with a white glyph drawn as paths (no font needed). */
function iconAtlas(): THREE.Texture {
  const S = 64, cv = document.createElement('canvas');
  cv.width = S * 4; cv.height = S;
  const x = cv.getContext('2d')!;
  SHOWN.forEach((st, i) => {
    const cx = i * S + S / 2, cy = S / 2;
    x.fillStyle = '#ffffff';
    x.beginPath(); x.arc(cx, cy, S / 2 - 1, 0, Math.PI * 2); x.fill();
    x.fillStyle = CHANGE_STYLE[st].css;
    x.beginPath(); x.arc(cx, cy, S / 2 - 5, 0, Math.PI * 2); x.fill();
    x.strokeStyle = '#ffffff'; x.fillStyle = '#ffffff'; x.lineWidth = 7; x.lineCap = 'round'; x.lineJoin = 'round';
    x.beginPath();
    if (st === 'added') { x.moveTo(cx - 14, cy); x.lineTo(cx + 14, cy); x.moveTo(cx, cy - 14); x.lineTo(cx, cy + 14); x.stroke(); }
    else if (st === 'deleted') { x.moveTo(cx - 14, cy); x.lineTo(cx + 14, cy); x.stroke(); }
    else if (st === 'modified') {
      // a pencil: shaft and tip
      x.lineWidth = 8; x.moveTo(cx + 11, cy - 11); x.lineTo(cx - 6, cy + 6); x.stroke();
      x.beginPath(); x.moveTo(cx - 9, cy + 3); x.lineTo(cx - 3, cy + 9); x.lineTo(cx - 14, cy + 14); x.closePath(); x.fill();
    } else {
      // a curved arrow
      x.lineWidth = 6; x.arc(cx, cy + 6, 13, Math.PI * 1.1, Math.PI * 1.95); x.stroke();
      x.beginPath(); x.moveTo(cx + 16, cy - 6); x.lineTo(cx + 12, cy + 7); x.lineTo(cx + 3, cy - 3); x.closePath(); x.fill();
    }
  });
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
