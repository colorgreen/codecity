// Day and night palettes, following prefers-color-scheme.
export interface Theme {
  name: 'day' | 'night';
  sky: number; fog: number; ground: number; grass: number; water: number;
  district: [number, number]; wall: number; wallTop: number; tower: number; roofTower: number;
  road: number; roadSel: number; street: [number, number]; roof: number; trunk: number; tree: number;
  hemiSky: number; hemiGround: number; hemi: number; sun: number; sunColor: number; windows: number;
  /** ground plots by nesting depth: district, estate, mini estate */
  plots: [number, number, number]; paved: [number, number]; hedge: number; fence: number; kerb: number; plinth: number;
  /** road network by level, the kerb under highways and avenues, the highway's centre dashes */
  net: { highway: number; avenue: number; lane: number; drive: number; kerb: number; dash: number };
}

export const DAY: Theme = {
  name: 'day', sky: 0xbfdcf0, fog: 0xcfe4f2, ground: 0x9cbf74, grass: 0x8db463, water: 0x5f9cc8,
  district: [0xd9cfb4, 0xcfc4a6], wall: 0xb9ab92, wallTop: 0xa69780, tower: 0xb3a58c, roofTower: 0x8c4a3a,
  road: 0xa8865a, roadSel: 0xf2a63a, street: [0x0f9e86, 0x2c6fe0], roof: 0x9c4f3c, trunk: 0x6b4a2f, tree: 0x4f8a3c,
  hemiSky: 0xffffff, hemiGround: 0x7a8f5a, hemi: 1.6, sun: 2.0, sunColor: 0xfff1d6, windows: 0x000000,
  plots: [0xcdbf9c, 0xdccfae, 0xeadfc4], paved: [0xb7b2a8, 0x9d978c], hedge: 0x4f7f3a, fence: 0x8a6440, kerb: 0x8f8a80, plinth: 0xc9c3b6,
  net: { highway: 0x8d8981, avenue: 0xa79a83, lane: 0xb29466, drive: 0xbfa27a, kerb: 0x5f5a52, dash: 0xf3ecd8 },
};

export const NIGHT: Theme = {
  name: 'night', sky: 0x101a30, fog: 0x14203a, ground: 0x3e5a40, grass: 0x38523a, water: 0x1a3458,
  district: [0x5b564c, 0x524d44], wall: 0x847c70, wallTop: 0x6e675c, tower: 0x7c7468, roofTower: 0x7a3a2e,
  road: 0x9a7f58, roadSel: 0xffb547, street: [0x2fd3b4, 0x5a9bff], roof: 0x7c4032, trunk: 0x4a3524, tree: 0x2f5a38,
  hemiSky: 0xb8c8f0, hemiGround: 0x2a3424, hemi: 1.35, sun: 1.25, sunColor: 0xc4d0ff, windows: 0xffc96b,
  plots: [0x4d483f, 0x5a554b, 0x676157], paved: [0x6c6a66, 0x56544f], hedge: 0x2f5232, fence: 0x6a4d32, kerb: 0x5e5a54, plinth: 0x77736b,
  net: { highway: 0x75736e, avenue: 0x857b6a, lane: 0x8f7853, drive: 0x9a8360, kerb: 0x3e3b36, dash: 0xd9d2bd },
};

export function prefersDark(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;
}

export function prefersReducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function currentTheme(): Theme { return prefersDark() ? NIGHT : DAY; }
