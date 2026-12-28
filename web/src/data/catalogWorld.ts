// Hidden developer aid (`?catalog=1`): every building model side by side, one area per kind named after it,
// each with the largest and the smallest size class so the uniform scaling is visible too.
import type { Area, Building, World } from '../types';
import { KINDS, KIND_INFO } from '../logic/kinds';
import { hashStr } from '../logic/rng';
import { roundedRect } from '../logic/coast';

/** An id whose hash turns the model's front to the default camera (see buildingRotation). */
function frontId(base: string): string {
  for (let i = 0; ; i++) { const id = i ? `${base}-${i}` : base; if (hashStr(id) % 4 < 2) return id; }
}

const COLS = 5, LOT = 8, PAD = 1, GAP = 4;

export function buildCatalogWorld(): World {
  const districts: Area[] = [];
  const buildings: Building[] = [];
  const dw = 2 * LOT + 2 * PAD, dd = LOT + 2 * PAD;
  KINDS.forEach((kind, i) => {
    const col = i % COLS, row = Math.floor(i / COLS);
    const rect = { x: 8 + col * (dw + GAP), z: 8 + row * (dd + GAP), w: dw, d: dd };
    const did = 'd-' + kind;
    districts.push({ id: did, cityId: 'c-cat', parentId: null, name: KIND_INFO[kind].name, path: 'katalog/' + kind, depth: 0, rect, buildings: 2, central: false, moved: false });
    ([4, 1] as const).forEach((size, j) => {
      const w = size + 1.5;
      buildings.push({
        id: frontId(`b-${kind}-${size}`), cityId: 'c-cat', areaId: did, shared: false, usedBy: [], path: `katalog/${kind}/${size}`, name: `${KIND_INFO[kind].name} (${size})`,
        kind, size, x: rect.x + PAD + j * LOT + (LOT - w) / 2, z: rect.z + PAD + (LOT - w) / 2, w, d: w,
        nloc: [0, 40, 150, 300, 500][size], functions: 3, maxCc: 2, churn: 0, hasTests: null, flags: [],
        house: { x: rect.x + PAD + j * LOT + (LOT - w) / 2, z: rect.z + PAD + (LOT - w) / 2, w, d: w }, annexes: [], preview: null,
      });
    });
  });
  const maxX = Math.max(...districts.map((d) => d.rect.x + d.rect.w)) + 8;
  const maxZ = Math.max(...districts.map((d) => d.rect.z + d.rect.d)) + 8;
  return {
    project: { key: 'katalog', name: 'Katalog budynków', ref: 'main', sha: 'katalog', scannedAt: '2026-12-26T00:00:00Z', preview: null, hypothetical: false },
    bounds: { minX: -20, minZ: -20, maxX: maxX + 20, maxZ: maxZ + 20 },
    cities: [{ id: 'c-cat', name: 'Katalog', role: 'other', stack: '-', rect: { x: 0, z: 0, w: maxX, d: maxZ }, stats: { buildings: buildings.length, nloc: 0 } }],
    areas: districts, buildings, gates: [], shapes: [], roads: [], routes: [], smells: [], network: { nodes: [], segments: [] }, flows: [], resources: [], traffic: [], abstractions: [],
    terrain: { islands: [{ id: 'i-cat', cityId: 'c-cat', outline: roundedRect({ x: -12, z: -12, w: maxX + 24, d: maxZ + 24 }, 16) }], river: null, bridges: [] },
    stats: { files: buildings.length, nloc: 0, functions: 0, endpoints: 0, shapes: 0, entities: 0, routes: 0, overCc: 0 },
  };
}
