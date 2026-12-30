// Day and night palettes, following prefers-color-scheme.

export interface Theme {
  name: 'day' | 'night';
  sky: number; fog: number; ground: number; grass: number; water: number;
  district: [number, number]; wall: number; wallTop: number; tower: number; roofTower: number;
  /** `street`: the roads of a selection (it depends on, it is used by); `mutual`: two estates depending on each other; `flow`: a clean flow */
  road: number; roadSel: number; street: [number, number]; mutual: number; flow: number; roof: number; trunk: number; tree: number;
  hemiSky: number; hemiGround: number; hemi: number; sun: number; sunColor: number; windows: number;
  /** ground plots by nesting depth: district, estate, mini estate */
  plots: [number, number, number];
  /** zones: one per district, estates inside in the same hue (`zoneTone`); null = neutral ground */
  zones: number[] | null; paved: [number, number]; hedge: number; fence: number; kerb: number; plinth: number;
  /** road network by level, the kerb under avenues, the centre dashes of bridges and the ferry line */
  net: { bridge: number; ferry: number; avenue: number; lane: number; drive: number; kerb: number; dash: number };
  /** coast and water: beach, surf line, the river (a little darker than the sea) and its current streaks */
  sand: number; foam: number; river: number; current: number;
  /** bridges: deck, railings, pillars; toll houses: walls and roof */
  deck: number; rail: number; pillar: number; toll: number; tollRoof: number;
  /** subtle estate border, lot pads under buildings, garden bushes */
  border: number; lot: number; bush: number;
}

// Day: sage, sand and clay. The districts get quiet zoning colours that only say which district you look at.
export const DAY: Theme = {
  name: 'day', sky: 0xe9e6da, fog: 0xe9e6da, ground: 0xd3cbb3, grass: 0xd3cbb3, water: 0xacc3bc,
  district: [0xcbc9c3, 0xc6c4be], wall: 0xe2e0db, wallTop: 0xcfcdc7, tower: 0xe8e6e1, roofTower: 0xbdbab3,
  road: 0xa9a7a1, roadSel: 0xf2a63a, street: [0x0f9e86, 0x2c6fe0], mutual: 0xc04f2b, flow: 0x546a86, roof: 0xbdbab3, trunk: 0xa9a7a1, tree: 0xbdbab3,
  hemiSky: 0xffffff, hemiGround: 0xcfcdc8, hemi: 1.9, sun: 2.1, sunColor: 0xffffff, windows: 0x000000,
  zones: [0xb3c0a0, 0xcdb795, 0xa6b8a6, 0xcfae97, 0xc2bf97, 0x9fb5ad, 0xc4ab93, 0xb9bd9f],
  plots: [0xcbc4ab, 0xd2ccb6, 0xd9d4c1], paved: [0xb5b3ad, 0xaba9a3], hedge: 0x939a7b, fence: 0xa9a7a1, kerb: 0x9d9b95, plinth: 0xbfbdb7,
  net: { bridge: 0xd2c4a5, ferry: 0xfaf7ee, avenue: 0xe2dac5, lane: 0xdcd3bd, drive: 0xd6cdb6, kerb: 0xa99d82, dash: 0xfaf7ee },
  sand: 0xc2b592, foam: 0xf0f3ea, river: 0x8aaea7, current: 0xa9c8c1,
  deck: 0xd2c4a5, rail: 0xdcdad5, pillar: 0xa7a59f, toll: 0xeceae6, tollRoof: 0xbdbab3,
  border: 0xe6e0cd, lot: 0xdfd8c6, bush: 0xbdbab3,
};

// Night: a neutral graphite model, without zones.
export const NIGHT: Theme = {
  name: 'night', sky: 0x17191c, fog: 0x17191c, ground: 0x3b3e42, grass: 0x3b3e42, water: 0x1f2428,
  district: [0x3b3e42, 0x383b3f], wall: 0x6a6d71, wallTop: 0x5c5f63, tower: 0x707377, roofTower: 0x55585c,
  road: 0x55585c, roadSel: 0xffb547, street: [0x2fd3b4, 0x5a9bff], mutual: 0xf0885a, flow: 0xa3b4ca, roof: 0x55585c, trunk: 0x55585c, tree: 0x45484c,
  hemiSky: 0xc8d0dc, hemiGround: 0x2a2c30, hemi: 1.35, sun: 1.05, sunColor: 0xc9d3ff, windows: 0xffc96b,
  zones: null,
  plots: [0x3c3f43, 0x424549, 0x484b4f], paved: [0x45484c, 0x3d4044], hedge: 0x5d6064, fence: 0x55585c, kerb: 0x585b5f, plinth: 0x5a5d61,
  net: { bridge: 0x585b5f, ferry: 0xc8ccd0, avenue: 0x5c5f63, lane: 0x535659, drive: 0x4d5054, kerb: 0x2a2d30, dash: 0xc8ccd0 },
  sand: 0x2a2d31, foam: 0x363d43, river: 0x2c3b46, current: 0x3c5161,
  deck: 0x505357, rail: 0x64676b, pillar: 0x3f4246, toll: 0x6c6f73, tollRoof: 0x55585c,
  border: 0x5f6266, lot: 0x55585c, bush: 0x45484c,
};

/** Plot colour of an estate `depth` levels deep in a zone: the same hue, a little lighter the deeper; null = neutral ground. */
export function zoneTone(theme: Theme, zone: number | null, depth: number): number {
  const d = Math.min(2, Math.max(0, depth));
  if (zone === null || !theme.zones) return theme.plots[d];
  const hex = theme.zones[zone % theme.zones.length], k = d * (theme.name === 'day' ? 0.12 : 0.05);
  const mix = (sh: number) => { const v = (hex >> sh) & 255; return Math.round(v + (255 - v) * k) << sh; };
  return mix(16) | mix(8) | mix(0);
}

export function prefersDark(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;
}

export function prefersReducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function currentTheme(): Theme { return prefersDark() ? NIGHT : DAY; }
