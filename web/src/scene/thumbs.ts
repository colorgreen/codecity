// Small pictures of each building model for the legend, rendered once with the main renderer into a render target.
import * as THREE from 'three';
import type { BuildingKind } from '../types';
import { KINDS } from '../logic/kinds';
import { modelGeometry, sailsGeometry, MILL_HUB } from './models';
import { buildingMaterial } from './buildings';

const SIZE = 72;
let cache: Map<BuildingKind, string> | null = null;

/** Data URLs (PNG) of every kind's model, three-quarter view on a transparent background. Empty map on failure. */
export function kindThumbnails(renderer: THREE.WebGLRenderer): Map<BuildingKind, string> {
  if (cache) return cache;
  const out = new Map<BuildingKind, string>();
  const rt = new THREE.WebGLRenderTarget(SIZE, SIZE, { samples: 4 });
  rt.texture.colorSpace = THREE.SRGBColorSpace;
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xffffff, 0xb9b3a8, 1.8));
  const sun = new THREE.DirectionalLight(0xfffaf0, 1.9);
  sun.position.set(-0.6, 1, 0.45);
  scene.add(sun);
  const cam = new THREE.PerspectiveCamera(30, 1, 0.1, 20);
  const mat = buildingMaterial(false);
  const sailMat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  const prevTarget = renderer.getRenderTarget();
  const prevClear = renderer.getClearColor(new THREE.Color()), prevAlpha = renderer.getClearAlpha();
  const px = new Uint8Array(SIZE * SIZE * 4);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE;
  const g = canvas.getContext('2d');
  try {
    renderer.setClearColor(0x000000, 0);
    for (const k of KINDS) {
      const geo = modelGeometry(k);
      geo.setAttribute('instanceTint', new THREE.InstancedBufferAttribute(new Float32Array([0]), 1));
      const mesh = new THREE.InstancedMesh(geo, mat, 1);
      mesh.setMatrixAt(0, new THREE.Matrix4());
      mesh.setColorAt(0, new THREE.Color(0xffffff));
      scene.add(mesh);
      let sails: THREE.Mesh | null = null;
      if (k === 'job') {
        sails = new THREE.Mesh(sailsGeometry(), sailMat);
        sails.position.set(...MILL_HUB);
        scene.add(sails);
      }
      const box = new THREE.Box3().setFromObject(mesh);
      if (sails) box.expandByObject(sails);
      const c = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3());
      const r = Math.max(size.x, size.y, size.z) * 2.1 + 0.4;
      cam.position.set(c.x + r * 0.55, c.y + r * 0.45, c.z + r * 0.7);
      cam.lookAt(c);
      renderer.setRenderTarget(rt);
      renderer.clear();
      renderer.render(scene, cam);
      renderer.readRenderTargetPixels(rt, 0, 0, SIZE, SIZE, px);
      if (g) {
        const img = g.createImageData(SIZE, SIZE);
        for (let y = 0; y < SIZE; y++) img.data.set(px.subarray((SIZE - 1 - y) * SIZE * 4, (SIZE - y) * SIZE * 4), y * SIZE * 4);
        g.putImageData(img, 0, 0);
        out.set(k, canvas.toDataURL('image/png'));
      }
      scene.remove(mesh);
      geo.dispose();
      mesh.dispose();
      if (sails) { scene.remove(sails); sails.geometry.dispose(); }
    }
  } catch {
    out.clear();
  } finally {
    renderer.setRenderTarget(prevTarget);
    renderer.setClearColor(prevClear, prevAlpha);
    rt.dispose();
    mat.dispose();
    sailMat.dispose();
  }
  cache = out;
  return out;
}
