// Land, surrounding water and procedural trees.
import * as THREE from 'three';
import type { World } from '../types';
import type { Theme } from './theme';
import { rng } from '../logic/rng';
import { setTRS, unitCone, unitCylinder } from './geometries';

/** `roads`: polylines outside the cities (highways, or routes of an older server) that trees keep clear of. */
export function buildTerrain(world: World, theme: Theme, roads: [number, number][][] = []): THREE.Group {
  const g = new THREE.Group();
  const b = world.bounds;
  const w = b.maxX - b.minX, d = b.maxZ - b.minZ;
  const cx = (b.minX + b.maxX) / 2, cz = (b.minZ + b.maxZ) / 2;
  const span = Math.max(w, d);
  const water = new THREE.Mesh(new THREE.PlaneGeometry(span * 8, span * 8).rotateX(-Math.PI / 2),
    new THREE.MeshLambertMaterial({ color: theme.water }));
  water.position.set(cx, -0.9, cz);
  water.name = 'water';
  // rounded island slightly larger than the bounds
  const shape = new THREE.Shape();
  const m = 24, rad = 40;
  const x0 = b.minX - m, z0 = b.minZ - m, x1 = b.maxX + m, z1 = b.maxZ + m;
  shape.moveTo(x0 + rad, z0);
  shape.lineTo(x1 - rad, z0); shape.quadraticCurveTo(x1, z0, x1, z0 + rad);
  shape.lineTo(x1, z1 - rad); shape.quadraticCurveTo(x1, z1, x1 - rad, z1);
  shape.lineTo(x0 + rad, z1); shape.quadraticCurveTo(x0, z1, x0, z1 - rad);
  shape.lineTo(x0, z0 + rad); shape.quadraticCurveTo(x0, z0, x0 + rad, z0);
  const land = new THREE.Mesh(
    new THREE.ExtrudeGeometry(shape, { depth: 1.2, bevelEnabled: true, bevelSize: 6, bevelThickness: 0.6, bevelSegments: 2, curveSegments: 8 }),
    new THREE.MeshLambertMaterial({ color: theme.ground }));
  // shape is in XY; lay it flat so shape y becomes world z, top face at y = 0
  land.geometry.rotateX(Math.PI / 2);
  land.position.y = -0.6; // bevel adds 0.6 above the cap
  land.name = 'ground';
  g.add(water, land);
  g.add(buildTrees(world, theme, roads));
  return g;
}

function nearRoad(lines: [number, number][][], x: number, z: number, r: number): boolean {
  for (const pts of lines) {
    for (let i = 1; i < pts.length; i++) {
      const [ax, az] = pts[i - 1], [bx, bz] = pts[i];
      const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
      if (Math.hypot(x - ax - dx * t, z - az - dz * t) < r) return true;
    }
  }
  return false;
}

function buildTrees(world: World, theme: Theme, roads: [number, number][][]): THREE.Group {
  const b = world.bounds;
  const r = rng(1234);
  const area = (b.maxX - b.minX + 40) * (b.maxZ - b.minZ + 40);
  const want = Math.min(700, Math.round(area / 500));
  const spots: [number, number, number][] = [];
  const lines = roads.length > 400 ? roads.slice(0, 400) : roads;
  for (let tries = 0; tries < want * 4 && spots.length < want; tries++) {
    const x = b.minX - 18 + r() * (b.maxX - b.minX + 36);
    const z = b.minZ - 18 + r() * (b.maxZ - b.minZ + 36);
    if (world.cities.some((c) => x > c.rect.x - 6 && x < c.rect.x + c.rect.w + 6 && z > c.rect.z - 6 && z < c.rect.z + c.rect.d + 6)) continue;
    if (nearRoad(lines, x, z, 5)) continue;
    spots.push([x, z, 0.7 + r() * 0.8]);
  }
  const g = new THREE.Group();
  const n = Math.max(1, spots.length);
  const trunks = new THREE.InstancedMesh(unitCylinder(5), new THREE.MeshLambertMaterial({ color: theme.trunk }), n);
  const crowns = new THREE.InstancedMesh(unitCone(6), new THREE.MeshLambertMaterial({ color: theme.tree }), n);
  spots.forEach(([x, z, s], i) => {
    setTRS(trunks, i, x, 0, z, 0.5 * s, 1.6 * s, 0.5 * s);
    setTRS(crowns, i, x, 1.2 * s, z, 3.2 * s, 5 * s, 3.2 * s);
  });
  trunks.count = crowns.count = spots.length;
  for (const m of [trunks, crowns]) { m.instanceMatrix.needsUpdate = true; m.computeBoundingSphere(); m.name = 'trees'; }
  g.add(trunks, crowns);
  return g;
}
