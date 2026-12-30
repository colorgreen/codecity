// Day and night palettes, following prefers-color-scheme.
export interface Theme {
  name: 'day' | 'night';
  sky: number; fog: number; ground: number; grass: number; water: number;
  district: [number, number]; wall: number; wallTop: number; tower: number; roofTower: number;
  road: number; roadSel: number; street: [number, number]; roof: number; trunk: number; tree: number;
  hemiSky: number; hemiGround: number; hemi: number; sun: number; sunColor: number; windows: number;
  /** ground plots by nesting depth: district, estate, mini estate */
  plots: [number, number, number]; paved: [number, number]; hedge: number; fence: number; kerb: number; plinth: number;
  /** road network by level, the kerb under avenues, the centre dashes of bridges and the ferry line */
  net: { bridge: number; ferry: number; avenue: number; lane: number; drive: number; kerb: number; dash: number };
  /** coast and water: beach, surf line, the river (a little darker than the sea) and its current streaks */
  sand: number; foam: number; river: number; current: number;
  /** bridges: deck, railings, pillars; toll houses: walls and roof */
  deck: number; rail: number; pillar: number; toll: number; tollRoof: number;
  /** subtle estate border, lot pads under buildings, garden bushes */
  border: number; lot: number; bush: number;
}

// An architect's massing model on a drawing board: a nearly monochrome warm-grey town (white buildings, pale plates,
// thin darker roads, a calm blue-grey river) so that the few signal colours (decision, problem, work, changes, lenses)
// are the only colour on the map.
export const DAY: Theme = {
  name: 'day', sky: 0xe3e6e7, fog: 0xe3e6e7, ground: 0xd9d7d1, grass: 0xd9d7d1, water: 0xc5ccd0,
  district: [0xcbc9c3, 0xc6c4be], wall: 0xe2e0db, wallTop: 0xcfcdc7, tower: 0xe8e6e1, roofTower: 0xbdbab3,
  road: 0xa9a7a1, roadSel: 0xf2a63a, street: [0x0f9e86, 0x2c6fe0], roof: 0xbdbab3, trunk: 0xa9a7a1, tree: 0xbdbab3,
  hemiSky: 0xffffff, hemiGround: 0xcfcdc8, hemi: 1.9, sun: 2.1, sunColor: 0xffffff, windows: 0x000000,
  plots: [0xcac8c2, 0xc1bfb9, 0xbab8b2], paved: [0xb5b3ad, 0xaba9a3], hedge: 0xa3a19b, fence: 0xa9a7a1, kerb: 0x9d9b95, plinth: 0xbfbdb7,
  net: { bridge: 0xb1afa9, ferry: 0xf6f6f4, avenue: 0xaeaca6, lane: 0xb9b7b1, drive: 0xc1bfb9, kerb: 0x96948e, dash: 0xf4f3ef },
  sand: 0xb2b0aa, foam: 0xe9edef, river: 0x9fb4c0, current: 0xb9cbd4,
  deck: 0xc9c7c1, rail: 0xdcdad5, pillar: 0xa7a59f, toll: 0xeceae6, tollRoof: 0xbdbab3,
  border: 0xa29f99, lot: 0xcbc9c3, bush: 0xbdbab3,
};

export const NIGHT: Theme = {
  name: 'night', sky: 0x17191c, fog: 0x17191c, ground: 0x3b3e42, grass: 0x3b3e42, water: 0x1f2428,
  district: [0x3b3e42, 0x383b3f], wall: 0x6a6d71, wallTop: 0x5c5f63, tower: 0x707377, roofTower: 0x55585c,
  road: 0x55585c, roadSel: 0xffb547, street: [0x2fd3b4, 0x5a9bff], roof: 0x55585c, trunk: 0x55585c, tree: 0x45484c,
  hemiSky: 0xc8d0dc, hemiGround: 0x2a2c30, hemi: 1.35, sun: 1.05, sunColor: 0xc9d3ff, windows: 0xffc96b,
  plots: [0x3c3f43, 0x424549, 0x484b4f], paved: [0x45484c, 0x3d4044], hedge: 0x5d6064, fence: 0x55585c, kerb: 0x585b5f, plinth: 0x5a5d61,
  net: { bridge: 0x585b5f, ferry: 0xc8ccd0, avenue: 0x5c5f63, lane: 0x535659, drive: 0x4d5054, kerb: 0x2a2d30, dash: 0xc8ccd0 },
  sand: 0x2a2d31, foam: 0x363d43, river: 0x2c3b46, current: 0x3c5161,
  deck: 0x505357, rail: 0x64676b, pillar: 0x3f4246, toll: 0x6c6f73, tollRoof: 0x55585c,
  border: 0x5f6266, lot: 0x55585c, bush: 0x45484c,
};

export function prefersDark(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;
}

export function prefersReducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function currentTheme(): Theme { return prefersDark() ? NIGHT : DAY; }
