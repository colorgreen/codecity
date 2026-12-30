// Buildings: one procedural model per kind (scene/models.ts), each kind one InstancedMesh, scaled uniformly to the
// footprint. Per-instance colour and tint carry the lens colours, dimming, selection and hover; windmill sails and
// chimney smoke are two more instanced meshes animated cheaply (off under prefers-reduced-motion). Seen from far away
// (a building a few pixels wide) every kind swaps to a two-tone box sharing the same instances, colours and tints, and
// the decoration hides: a big project's overview costs a fraction of the triangles.
import * as THREE from 'three';
import type { Building, BuildingKind } from '../types';
import { LOOK, LOOKS } from '../logic/look';
import type { Theme } from './theme';
import { MILL_HUB, SMOKE, modelGeometry, sailsGeometry } from './models';
import { houseRect, modelScale } from '../logic/kinds';
import { hashStr } from '../logic/rng';

/** Model rotations by hash: the front faces the default camera or one side, never straight away from it. */
const ROTS = [0, 0, Math.PI / 2, -Math.PI / 2];
const PUFFS = 3;
const UP = new THREE.Vector3(0, 1, 0);

export function buildingRotation(b: Pick<Building, 'id'>): number { return ROTS[hashStr(b.id) % ROTS.length]; }

/** Model-to-world matrix (relative to the district tiles) of a building: the model stands on its house. */
export function buildingMatrix(b: Building, out = new THREE.Matrix4()): THREE.Matrix4 {
  const s = modelScale(b), h = houseRect(b);
  return out.compose(new THREE.Vector3(h.x + h.w / 2, 0, h.z + h.d / 2),
    new THREE.Quaternion().setFromAxisAngle(UP, buildingRotation(b)), new THREE.Vector3(s, s, s));
}

/** Lambert with vertex colours; `instanceTint` blends an instance from its own colours to the instance colour. */
export function buildingMaterial(night: boolean): THREE.MeshLambertMaterial {
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, emissive: night ? 0x1a1712 : 0x000000 });
  const uNight = { value: night ? 1 : 0 };
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uNight = uNight;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float glow;\nattribute float instanceTint;\nvarying float vGlow;')
      .replace('#include <color_vertex>', `
        vColor = vec4(color, 1.0);
        #ifdef USE_INSTANCING_COLOR
          // the model's own light greys keep their shading under a lens colour: walls carry the colour as is
          float lum = dot(color, vec3(0.2126, 0.7152, 0.0722));
          vec3 tinted = instanceColor.rgb * (0.7 + 0.3 * lum);
          vColor.rgb = mix(color, tinted, instanceTint);
        #endif
        vGlow = glow * (1.0 - instanceTint);`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uNight;\nvarying float vGlow;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vGlow * uNight * vec3(1.0, 0.72, 0.36);');
  };
  mat.customProgramCacheKey = () => 'codecity-building';
  return mat;
}

interface Slot { mesh: THREE.InstancedMesh; i: number }

/** Dimmed buildings by day: a grey a little darker than the plates, so they recede without vanishing. */
export const DIM_DAY = 0xcac7c0;

/** Below this many pixels per metre buildings are drawn as boxes. */
export const LOD_PPM = 0.8;

/** A box over a model's bounds, its top in the colour of the model's roofs and its sides of its walls. */
export function lodGeometry(model: THREE.BufferGeometry): THREE.BufferGeometry {
  model.computeBoundingBox();
  const bb = model.boundingBox!, size = new THREE.Vector3(), mid = new THREE.Vector3();
  bb.getSize(size); bb.getCenter(mid);
  const box = new THREE.BoxGeometry(size.x, size.y * 0.8, size.z).translate(mid.x, bb.min.y + size.y * 0.4, mid.z).toNonIndexed();
  const col = model.getAttribute('color'), nor = model.getAttribute('normal');
  const top = new THREE.Color(0, 0, 0), side = new THREE.Color(0, 0, 0);
  let nt = 0, ns = 0;
  if (col) for (let i = 0; i < col.count; i++) {
    const up = nor ? nor.getY(i) > 0.5 : false;
    if (up) { top.r += col.getX(i); top.g += col.getY(i); top.b += col.getZ(i); nt++; } else { side.r += col.getX(i); side.g += col.getY(i); side.b += col.getZ(i); ns++; }
  }
  if (nt) top.multiplyScalar(1 / nt); else top.setRGB(0.8, 0.78, 0.74);
  if (ns) side.multiplyScalar(1 / ns); else side.copy(top);
  // seen from far away the box reads by its coloured top over its shaded sides
  const paper = new THREE.Color(0xf7f5f0);
  top.lerp(paper, LOOKS[LOOK].paper);
  const bn = box.getAttribute('normal'), colors = new Float32Array(bn.count * 3);
  for (let i = 0; i < bn.count; i++) (bn.getY(i) > 0.5 ? top : side).toArray(colors, i * 3);
  box.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  box.setAttribute('glow', new THREE.BufferAttribute(new Float32Array(bn.count), 1));
  return box;
}

export class BuildingLayer {
  group = new THREE.Group();
  /** pickable meshes (one per kind present) */
  meshes: THREE.InstancedMesh[] = [];
  /** the far-away boxes, one per kind, sharing the instances of `meshes` */
  private lods: THREE.InstancedMesh[] = [];
  private far = false;
  private owners = new Map<THREE.InstancedMesh, number[]>();
  private slots: Slot[] = [];
  private tints = new Map<THREE.InstancedMesh, THREE.InstancedBufferAttribute>();
  private material: THREE.MeshLambertMaterial;
  private matrices: THREE.Matrix4[];
  private base: { color: number; tint: number }[] = [];
  private hover = -1;
  // decoration
  private sails: THREE.InstancedMesh | null = null;
  private sailOwners: number[] = [];
  private sailAngle = 0;
  private smoke: THREE.InstancedMesh | null = null;
  private smokeSrc: THREE.Vector3[] = [];
  private smokeScale: number[] = [];
  private smokeOwner: number[] = [];
  private time = 0;

  constructor(private buildings: Building[], private theme: Theme) {
    this.material = buildingMaterial(theme.name === 'night');
    this.matrices = buildings.map((b) => buildingMatrix(b));
    const byKind = new Map<BuildingKind, number[]>();
    buildings.forEach((b, bi) => {
      if (!byKind.has(b.kind)) byKind.set(b.kind, []);
      byKind.get(b.kind)!.push(bi);
    });
    const white = new THREE.Color(0xffffff);
    for (const [kind, list] of byKind) {
      const geo = modelGeometry(kind);
      const tint = new THREE.InstancedBufferAttribute(new Float32Array(list.length), 1);
      geo.setAttribute('instanceTint', tint);
      const mesh = new THREE.InstancedMesh(geo, this.material, list.length);
      mesh.name = 'building-' + kind;
      list.forEach((bi, i) => {
        mesh.setMatrixAt(i, this.matrices[bi]);
        mesh.setColorAt(i, white);
        this.slots[bi] = { mesh, i };
      });
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingBox();
      mesh.computeBoundingSphere();
      this.owners.set(mesh, list);
      this.tints.set(mesh, tint);
      this.meshes.push(mesh);
      this.group.add(mesh);
      const lg = lodGeometry(geo);
      lg.setAttribute('instanceTint', tint);
      const lod = new THREE.InstancedMesh(lg, this.material, list.length);
      lod.name = 'building-far-' + kind;
      lod.instanceMatrix = mesh.instanceMatrix;
      lod.instanceColor = mesh.instanceColor;
      lod.boundingBox = mesh.boundingBox; lod.boundingSphere = mesh.boundingSphere;
      lod.visible = false;
      lod.raycast = () => {};
      this.lods.push(lod);
      this.group.add(lod);
    }
    this.buildDecor();
  }

  private buildDecor(): void {
    const mills = this.buildings.map((b, i) => (b.kind === 'job' ? i : -1)).filter((i) => i >= 0);
    if (mills.length) {
      this.sails = new THREE.InstancedMesh(sailsGeometry(), new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }), mills.length);
      this.sails.name = 'sails';
      this.sailOwners = mills;
      this.sails.frustumCulled = false;
      this.group.add(this.sails);
      this.layoutSails();
    }
    const v = new THREE.Vector3();
    this.buildings.forEach((b, bi) => {
      const src = SMOKE[b.kind];
      if (!src) return;
      v.set(...src).applyMatrix4(this.matrices[bi]);
      this.smokeSrc.push(v.clone());
      this.smokeScale.push(modelScale(b));
      this.smokeOwner.push(bi);
    });
    if (this.smokeSrc.length) {
      const mat = new THREE.MeshBasicMaterial({ color: this.theme.name === 'night' ? 0x8a8c96 : 0xf2efe9, transparent: true, opacity: 0.35, depthWrite: false });
      this.smoke = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.5, 1), mat, this.smokeSrc.length * PUFFS);
      this.smoke.name = 'smoke';
      this.smoke.frustumCulled = false;
      this.group.add(this.smoke);
      this.layoutSmoke();
    }
  }

  /** True when there is something to animate. */
  get animated(): boolean { return !this.far && !!(this.sails || this.smoke); }

  /** Swap to the boxes below LOD_PPM pixels per metre (and back); true when it changed. */
  setDetail(ppm: number): boolean {
    const far = ppm < LOD_PPM;
    if (far === this.far) return false;
    this.far = far;
    for (const m of this.meshes) m.visible = !far;
    for (const m of this.lods) m.visible = far;
    if (this.sails) this.sails.visible = !far;
    if (this.smoke) this.smoke.visible = !far;
    return true;
  }

  /** Advance decoration (sails, smoke) by dt seconds. */
  animate(dt: number): void {
    if (!this.animated) return;
    this.time += dt;
    this.sailAngle -= dt * 0.9;
    if (this.sails) this.layoutSails();
    if (this.smoke) this.layoutSmoke();
  }

  private layoutSails(): void {
    const m = new THREE.Matrix4(), local = new THREE.Matrix4();
    this.sailOwners.forEach((bi, i) => {
      local.makeRotationZ(this.sailAngle + (hashStr(this.buildings[bi].id) % 7));
      local.setPosition(MILL_HUB[0], MILL_HUB[1], MILL_HUB[2]);
      m.multiplyMatrices(this.matrices[bi], local);
      if (this.hiddenSet.has(bi)) m.makeScale(0, 0, 0);
      this.sails!.setMatrixAt(i, m);
    });
    this.sails!.instanceMatrix.needsUpdate = true;
  }

  private layoutSmoke(): void {
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3();
    this.smokeSrc.forEach((src, k) => {
      const sc = this.hiddenSet.has(this.smokeOwner[k]) ? 0 : this.smokeScale[k];
      for (let j = 0; j < PUFFS; j++) {
        const t = (this.time * 0.35 + j / PUFFS + (k % 5) * 0.13) % 1;
        const size = sc * (0.05 + 0.12 * t) * (t > 0.75 ? (1 - t) / 0.25 : 1);
        p.set(src.x + sc * 0.14 * t, src.y + 0.05 + sc * 0.6 * t, src.z - sc * 0.05 * t);
        q.setFromAxisAngle(UP, t * 3 + j);
        m.compose(p, q, s.set(size, size * 0.85, size));
        this.smoke!.setMatrixAt(k * PUFFS + j, m);
      }
    });
    this.smoke!.instanceMatrix.needsUpdate = true;
  }

  private hiddenSet: ReadonlySet<number> = new Set();
  /**
   * Hide some buildings' models (drawn by another layer instead, e.g. as a blueprint): their instances shrink to
   * nothing (so they are not picked either) and their sails and smoke go with them; the rest stand as built.
   */
  setHidden(hidden: ReadonlySet<number>): void {
    const prev = this.hiddenSet;
    this.hiddenSet = new Set(hidden);
    const zero = new THREE.Matrix4().makeScale(0, 0, 0);
    const touched = new Set<THREE.InstancedMesh>();
    for (const bi of new Set([...prev, ...hidden])) {
      const slot = this.slots[bi];
      if (!slot) continue;
      slot.mesh.setMatrixAt(slot.i, hidden.has(bi) ? zero : this.matrices[bi]);
      touched.add(slot.mesh);
    }
    for (const m of touched) { m.instanceMatrix.needsUpdate = true; m.computeBoundingSphere(); }
    if (this.sails) this.layoutSails();
    if (this.smoke) this.layoutSmoke();
  }

  /** Index of the building hit by a raycast intersection, or -1. */
  ownerOf(hit: THREE.Intersection): number {
    const list = this.owners.get(hit.object as THREE.InstancedMesh);
    return list && hit.instanceId !== undefined ? list[hit.instanceId] : -1;
  }

  /**
   * Colour the buildings. `colorOf` null keeps each model's own colours (the "Rodzaj" lens); otherwise the whole
   * building is tinted by the lens colour. With a focus set the rest is dimmed; `accent` overrides colours
   * (selection, readers, writers); `strong` accents (the changes of a turn) take the colour almost fully, still shaded.
   */
  paint(colorOf: ((b: Building) => number) | null, focus: Set<number> | null, accent: Map<number, number>, dim = 0.7, strong: Set<number> | null = null): void {
    const grey = new THREE.Color(this.theme.name === 'night' ? 0x3a3a3a : DIM_DAY);
    const c = new THREE.Color(), g = new THREE.Color();
    this.base = this.buildings.map((b, bi) => {
      let color = 0xffffff, tint = 0;
      if (accent.has(bi)) { color = accent.get(bi)!; tint = strong?.has(bi) ? 0.94 : 0.62; }
      else if (colorOf) { color = colorOf(b); tint = 1; }
      if (focus && !focus.has(bi) && !accent.has(bi)) {
        if (tint === 0) { color = grey.getHex(); tint = dim; }
        else color = c.setHex(color).lerp(g.copy(grey), dim).getHex();
      }
      return { color, tint };
    });
    this.buildings.forEach((_, bi) => this.write(bi));
    this.flush();
  }

  /** Highlight the building under the pointer (-1 for none). Returns true when something changed. */
  setHover(bi: number): boolean {
    if (bi === this.hover) return false;
    const prev = this.hover;
    this.hover = bi;
    if (prev >= 0) this.write(prev);
    if (bi >= 0) this.write(bi);
    this.flush();
    return true;
  }

  private write(bi: number): void {
    const slot = this.slots[bi], base = this.base[bi];
    if (!slot || !base) return;
    const c = new THREE.Color(base.color);
    let tint = base.tint;
    if (bi === this.hover) {
      if (tint === 0) { c.setHex(0xfff0c0); tint = 0.35; } else c.lerp(new THREE.Color(0xffffff), 0.35);
    }
    slot.mesh.setColorAt(slot.i, c);
    this.tints.get(slot.mesh)!.setX(slot.i, tint);
  }

  private flush(): void {
    for (const m of this.meshes) {
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
      this.tints.get(m)!.needsUpdate = true;
    }
  }

  dispose(): void {
    for (const m of this.meshes) { m.geometry.dispose(); m.dispose(); }
    for (const m of this.lods) m.geometry.dispose();
    this.material.dispose();
    for (const m of [this.sails, this.smoke]) if (m) { m.geometry.dispose(); (m.material as THREE.Material).dispose(); m.dispose(); }
  }
}
