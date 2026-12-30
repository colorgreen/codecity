// Day and night palettes, following prefers-color-scheme.
import { LOOK, LOOKS, type LookId } from '../logic/look';

export interface Theme {
  name: 'day' | 'night';
  sky: number; fog: number; ground: number; grass: number; water: number;
  district: [number, number]; wall: number; wallTop: number; tower: number; roofTower: number;
  road: number; roadSel: number; street: [number, number]; roof: number; trunk: number; tree: number;
  hemiSky: number; hemiGround: number; hemi: number; sun: number; sunColor: number; windows: number;
  /** ground plots by nesting depth: district, estate, mini estate */
  plots: [number, number, number];
  /** pastel zones: one per district, estates inside in the same hue (`zoneTone`) */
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

// The base: an architect's massing model, nearly monochrome. The looks (logic/look.ts) recolour its ground, water and
// roads, and most give the districts quiet zoning colours that only say which district you look at.
export const DAY: Theme = {
  name: 'day', sky: 0xe3e6e7, fog: 0xe3e6e7, ground: 0xd9d7d1, grass: 0xd9d7d1, water: 0xc5ccd0,
  district: [0xcbc9c3, 0xc6c4be], wall: 0xe2e0db, wallTop: 0xcfcdc7, tower: 0xe8e6e1, roofTower: 0xbdbab3,
  road: 0xa9a7a1, roadSel: 0xf2a63a, street: [0x0f9e86, 0x2c6fe0], roof: 0xbdbab3, trunk: 0xa9a7a1, tree: 0xbdbab3,
  hemiSky: 0xffffff, hemiGround: 0xcfcdc8, hemi: 1.9, sun: 2.1, sunColor: 0xffffff, windows: 0x000000,
  zones: null,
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
  zones: null,
  plots: [0x3c3f43, 0x424549, 0x484b4f], paved: [0x45484c, 0x3d4044], hedge: 0x5d6064, fence: 0x55585c, kerb: 0x585b5f, plinth: 0x5a5d61,
  net: { bridge: 0x585b5f, ferry: 0xc8ccd0, avenue: 0x5c5f63, lane: 0x535659, drive: 0x4d5054, kerb: 0x2a2d30, dash: 0xc8ccd0 },
  sand: 0x2a2d31, foam: 0x363d43, river: 0x2c3b46, current: 0x3c5161,
  deck: 0x505357, rail: 0x64676b, pillar: 0x3f4246, toll: 0x6c6f73, tollRoof: 0x55585c,
  border: 0x5f6266, lot: 0x55585c, bush: 0x45484c,
};

const LOOK_DAY: Partial<Record<LookId, Partial<Theme>>> = {
  // grey ground as before, blue water; the colour is on the roofs
  dachy: { ground: 0xd6d6cd, grass: 0xd6d6cd, water: 0xb5cbd3, river: 0x8fb3c3, current: 0xafccd8, sky: 0xdde7ea, fog: 0xdde7ea },
  // a watercolour plan: each district a thin wash of its own tint
  akwarela: { sky: 0xdce9ec, fog: 0xdce9ec, ground: 0xccd5bd, grass: 0xccd5bd, water: 0xb2ced5, river: 0x8db8c6, current: 0xaed0da, sand: 0xcfc6ab, foam: 0xeef5f5,
    zones: [0xd9bfa2, 0xafc3d6, 0xd6b3b3, 0xbfb7d2, 0xd3cb9f, 0xa9c8bc, 0xcfb4c6, 0xbccb9c], plots: [0xc9cfbd, 0xd0d5c5, 0xd7dbce],
    net: { bridge: 0xd3cab6, ferry: 0xf8f8f4, avenue: 0xdeD8c8, lane: 0xd8d2c1, drive: 0xd3cdbc, kerb: 0xa9a390, dash: 0xf8f6ee }, border: 0xe8e8de, hedge: 0x9ca18c, lot: 0xdcd9cd },
  // tone on tone: blue-greys only, warm roofs stand out of them
  mgla: { sky: 0xdde5ec, fog: 0xdde5ec, ground: 0xc6d0d8, grass: 0xc6d0d8, water: 0xa6bbca, river: 0x86a4b8, current: 0xa5bfd0, sand: 0xb4bfc6, foam: 0xe6eef3,
    zones: [0xb3c4d3, 0xa9bfca, 0xb9c0d2, 0xaac3c6, 0xbcc9d4, 0xb0b9cd, 0xa4b8c6, 0xb6cbce], plots: [0xbcc8d1, 0xc4ced6, 0xccd5dc],
    net: { bridge: 0xc9d2d9, ferry: 0xf4f8fa, avenue: 0xdbe2e7, lane: 0xd4dce2, drive: 0xced7dd, kerb: 0x94a3ae, dash: 0xf4f8fa }, border: 0xdfe6eb, hedge: 0x8c9dab, lot: 0xd3dbe1, deck: 0xc9d2d9 },
  // earth colours: sage, sand, clay
  szalwia: { sky: 0xe9e6da, fog: 0xe9e6da, ground: 0xd3cbb3, grass: 0xd3cbb3, water: 0xacc3bc, river: 0x8aaea7, current: 0xa9c8c1, sand: 0xc2b592, foam: 0xf0f3ea,
    zones: [0xb3c0a0, 0xcdb795, 0xa6b8a6, 0xcfae97, 0xc2bf97, 0x9fb5ad, 0xc4ab93, 0xb9bd9f], plots: [0xcbc4ab, 0xd2ccb6, 0xd9d4c1],
    net: { bridge: 0xd2c4a5, ferry: 0xfaf7ee, avenue: 0xe2dac5, lane: 0xdcd3bd, drive: 0xd6cdb6, kerb: 0xa99d82, dash: 0xfaf7ee }, border: 0xe6e0cd, hedge: 0x939a7b, lot: 0xdfd8c6, deck: 0xd2c4a5 },
};
const DUSK: Partial<Theme> = { sky: 0x202b38, fog: 0x202b38, ground: 0x46535c, grass: 0x46535c, water: 0x263a4b, river: 0x35566b, current: 0x4b7188, sand: 0x3f4c55, foam: 0x54707f,
  zones: [0x6a5f5a, 0x4d6175, 0x695660, 0x5b5974, 0x66644f, 0x4a6965, 0x65566b, 0x5a6852], plots: [0x4c5962, 0x55626b, 0x5e6b74],
  net: { bridge: 0x727a82, ferry: 0xd0d8de, avenue: 0x788088, lane: 0x6e767e, drive: 0x656d75, kerb: 0x2f3a42, dash: 0xd0d8de }, border: 0x7e8b94, hedge: 0x84919a, lot: 0x66727b, hemi: 1.9, sun: 1.5 };

function themeOf(dark: boolean): Theme {
  if (LOOKS[LOOK].dark) return { ...NIGHT, ...DUSK };
  return dark ? NIGHT : { ...DAY, ...LOOK_DAY[LOOK] };
}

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

export function currentTheme(): Theme { return themeOf(prefersDark()); }
