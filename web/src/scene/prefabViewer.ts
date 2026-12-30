// The prefab view's turntable: one building model, large, on a stone turntable you can orbit (drag) and zoom (wheel,
// pinch). Its own small renderer, created on first use; it renders only while shown, and spins slowly unless the user
// prefers reduced motion or has just dragged it.
import * as THREE from 'three';
import type { BuildingKind } from '../types';
import { MILL_HUB, modelGeometry, sailsGeometry } from './models';
import { buildingMaterial } from './buildings';
import { dragRotation, type RotateInvert } from '../camera/prefs';
import { KIND_TOP } from '../logic/kinds';

export class PrefabViewer {
  canvas: HTMLCanvasElement;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(32, 1, 0.05, 50);
  private model = new THREE.Group();
  private yaw = 0.6;
  private pitch = 1.05;
  private dist = 3.2;
  private shown = false;
  private dirty = true;
  private last = 0;
  private idleUntil = 0;
  private drag: { x: number; y: number } | null = null;
  private pointers = new Map<number, { x: number; y: number }>();
  private pinch = 0;
  private sails: THREE.Mesh | null = null;
  private mat = buildingMaterial(false);

  constructor(private reduced: () => boolean, private invert: () => RotateInvert) {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'prefab-canvas';
    this.canvas.setAttribute('aria-label', 'Model budynku: przeciągnij, żeby obrócić, kółkiem przybliż');
    this.canvas.addEventListener('pointerdown', (e) => {
      this.canvas.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this.drag = { x: e.clientX, y: e.clientY };
      this.idleUntil = performance.now() + 4000;
    });
    this.canvas.addEventListener('pointermove', (e) => {
      if (!this.pointers.has(e.pointerId)) return;
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (this.pinch) this.zoom(this.pinch / d);
        this.pinch = d;
        return;
      }
      if (!this.drag) return;
      const r = dragRotation(e.clientX - this.drag.x, e.clientY - this.drag.y, this.invert());
      this.yaw += r.yaw;
      this.pitch = Math.min(1.45, Math.max(0.25, this.pitch + r.pitch));
      this.drag = { x: e.clientX, y: e.clientY };
      this.idleUntil = performance.now() + 4000;
      this.dirty = true;
    });
    const up = (e: PointerEvent) => { this.pointers.delete(e.pointerId); this.pinch = 0; if (!this.pointers.size) this.drag = null; };
    this.canvas.addEventListener('pointerup', up);
    this.canvas.addEventListener('pointercancel', up);
    this.canvas.addEventListener('wheel', (e) => { e.preventDefault(); this.zoom(Math.exp(Math.max(-200, Math.min(200, e.deltaY)) * 0.0015)); }, { passive: false });
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0xb9b3a8, 1.8));
    const sun = new THREE.DirectionalLight(0xfffaf0, 1.9);
    sun.position.set(-0.6, 1, 0.45);
    this.scene.add(sun, this.model);
    new ResizeObserver(() => { this.dirty = true; }).observe(this.canvas);
  }

  private zoom(f: number): void { this.dist = Math.min(7, Math.max(1.4, this.dist * f)); this.dirty = true; }

  /** Show one model; `shared` puts it on a plinth like on the map. Returns false when WebGL is not available. */
  show(kind: BuildingKind, shared: boolean, night: boolean): boolean {
    if (!this.renderer) {
      try {
        this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: true });
        this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
      } catch { return false; }
    }
    this.clear();
    const geo = modelGeometry(kind);
    geo.setAttribute('instanceTint', new THREE.InstancedBufferAttribute(new Float32Array([0]), 1));
    const mesh = new THREE.InstancedMesh(geo, this.mat, 1);
    mesh.setMatrixAt(0, new THREE.Matrix4());
    mesh.setColorAt(0, new THREE.Color(0xffffff));
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.78, 0.82, 0.06, 40), new THREE.MeshLambertMaterial({ color: night ? 0x4a4d51 : 0xd8d4cb }));
    disc.position.y = -0.03;
    this.model.add(disc, mesh);
    if (shared) {
      const pl = new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.05, 0.86), new THREE.MeshLambertMaterial({ color: night ? 0x5a5d61 : 0xcbc7be }));
      pl.position.y = 0.0;
      this.model.add(pl);
      mesh.position.y = 0.025;
    }
    if (kind === 'job') {
      this.sails = new THREE.Mesh(sailsGeometry(), new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }));
      this.sails.position.set(...MILL_HUB);
      this.model.add(this.sails);
    }
    const top = KIND_TOP[kind] ?? 1;
    this.dist = 2.2 + top * 1.1;
    this.model.position.y = -top * 0.35;
    this.shown = true;
    this.dirty = true;
    this.last = performance.now();
    requestAnimationFrame(this.loop);
    return true;
  }

  hide(): void { this.shown = false; this.clear(); }

  private clear(): void {
    for (const o of [...this.model.children]) {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      if (m.material !== this.mat) (m.material as THREE.Material)?.dispose?.();
      this.model.remove(o);
    }
    this.sails = null;
  }

  private loop = (now: number) => {
    if (!this.shown || !this.renderer) return;
    requestAnimationFrame(this.loop);
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    const spin = !this.reduced() && now > this.idleUntil;
    if (spin) { this.yaw += dt * 0.35; this.dirty = true; }
    if (this.sails && !this.reduced()) { this.sails.rotation.z -= dt * 0.9; this.dirty = true; }
    if (!this.dirty) return;
    this.dirty = false;
    const w = this.canvas.clientWidth || 1, h = this.canvas.clientHeight || 1;
    if (this.canvas.width !== Math.round(w * this.renderer.getPixelRatio()) || this.canvas.height !== Math.round(h * this.renderer.getPixelRatio())) {
      this.renderer.setSize(w, h, false);
    }
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    const d = this.dist;
    this.camera.position.set(d * Math.sin(this.pitch) * Math.sin(this.yaw), d * Math.cos(this.pitch), d * Math.sin(this.pitch) * Math.cos(this.yaw));
    this.camera.lookAt(0, 0.15, 0);
    this.renderer.render(this.scene, this.camera);
  };
}
