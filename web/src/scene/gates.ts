// Toll houses at the gates: the API's way in from its bridge (or pier). Two booths flank the road with a lintel and a
// roof over it, the gate's name on both faces of the lintel. Instanced, plus one invisible pick box per gate.
import * as THREE from 'three';
import type { Gate } from '../types';
import type { Theme } from './theme';
import { setTRS, unitBox, unitPyramid } from './geometries';
import { BannerSet, gateNormal } from './banners';
import { GATE_H } from './levels';

export class GateLayer {
  group = new THREE.Group();
  gatePick: THREE.InstancedMesh;
  private disposables: { dispose(): void }[] = [];
  private banners: BannerSet;

  constructor(private gates: Gate[], theme: Theme) {
    const lambert = (color: number) => this.keep(new THREE.MeshLambertMaterial({ color }));
    const box = this.keep(unitBox()), pyr = this.keep(unitPyramid());
    const n = Math.max(1, gates.length);
    const booths = new THREE.InstancedMesh(box, lambert(theme.toll), n * 2);
    const caps = new THREE.InstancedMesh(pyr, lambert(theme.tollRoof), n * 2);
    const lintels = new THREE.InstancedMesh(box, lambert(theme.pillar), n);
    const roofs = new THREE.InstancedMesh(box, lambert(theme.tollRoof), n);
    this.gatePick = new THREE.InstancedMesh(box, this.keep(new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, colorWrite: false })), n);
    gates.forEach((g, i) => {
      const [nx, nz] = gateNormal(g);
      // local X of the boxes runs across the road
      const rot = -(g.angle + Math.PI / 2);
      const tx = -nz, tz = nx, half = g.width / 2 + 1.4;
      for (const k of [0, 1]) {
        const s = k ? 1 : -1, x = g.x + tx * half * s, z = g.z + tz * half * s;
        setTRS(booths, i * 2 + k, x, 0, z, 2.6, GATE_H + 0.6, 3.2, rot);
        setTRS(caps, i * 2 + k, x, GATE_H + 2.4, z, 3.4, 1.8, 3.8, rot);
      }
      setTRS(lintels, i, g.x, GATE_H + 0.6, g.z, g.width + 4.6, 1.8, 2.4, rot);
      setTRS(roofs, i, g.x, GATE_H + 2.4, g.z, g.width + 3, 0.45, 3, rot);
      setTRS(this.gatePick, i, g.x, 0, g.z, g.width + 6, GATE_H + 5, 7, rot);
    });
    for (const m of [lintels, roofs, this.gatePick]) m.count = gates.length;
    booths.count = caps.count = gates.length * 2;
    this.group.add(booths, caps, lintels, roofs, this.gatePick);
    this.banners = new BannerSet(gates, theme.name === 'night', GATE_H + 0.6);
    if (this.banners.meshes.length) this.group.add(...this.banners.meshes);
    for (const o of this.group.children) {
      if (!(o instanceof THREE.InstancedMesh)) continue;
      o.instanceMatrix.needsUpdate = true;
      o.computeBoundingSphere();
      if (o !== this.gatePick) o.raycast = () => {};
    }
  }

  private keep<T extends { dispose(): void }>(x: T): T { this.disposables.push(x); return x; }

  /** Objects that can be clicked: the gate pick boxes and the banners. */
  get pickables(): THREE.Object3D[] { return [this.gatePick, ...this.banners.meshes]; }

  /** Name banners where they read, pennants elsewhere (see BannerSet.update). */
  updateBanners(camera: THREE.PerspectiveCamera, viewportH: number, focus: ReadonlySet<string>): boolean { return this.banners.update(camera, viewportH, focus); }

  gateOf(hit: THREE.Intersection): Gate | null {
    if (hit.object === this.gatePick && hit.instanceId !== undefined) return this.gates[hit.instanceId] ?? null;
    const id = this.banners.gateOf(hit);
    return id ? this.gates.find((g) => g.id === id) ?? null : null;
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose();
    this.banners.dispose();
    for (const o of this.group.children) if (o instanceof THREE.InstancedMesh) o.dispose();
  }
}
