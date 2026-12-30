// Day and night palettes, following prefers-color-scheme.
export interface Theme {
  name: 'day' | 'night';
  sky: number; fog: number; ground: number; grass: number; water: number;
  district: [number, number]; wall: number; wallTop: number; tower: number; roofTower: number;
  road: number; roadSel: number; street: [number, number]; roof: number; trunk: number; tree: number;
  hemiSky: number; hemiGround: number; hemi: number; sun: number; sunColor: number; windows: number;
  /** ground plots by nesting depth: district, estate, mini estate */
  plots: [number, number, number];
  /** pastel zones: one per district, estates inside in the same hue (`zoneTone`) */
  zones: number[]; paved: [number, number]; hedge: number; fence: number; kerb: number; plinth: number;
  /** road network by level, the kerb under avenues, the centre dashes of bridges and the ferry line */
  net: { bridge: number; ferry: number; avenue: number; lane: number; drive: number; kerb: number; dash: number };
  /** coast and water: beach, surf line, the river (a little darker than the sea) and its current streaks */
  sand: number; foam: number; river: number; current: number;
  /** bridges: deck, railings, pillars; toll houses: walls and roof */
  deck: number; rail: number; pillar: number; toll: number; tollRoof: number;
  /** subtle estate border, lot pads under buildings, garden bushes */
  border: number; lot: number; bush: number;
}

// A coloured town plan: teal water, a soft green land, light roads and every district in its own pastel zone (the
// zoning colours say which district you look at, nothing else), with buildings in the colour of their kind. Signals
// (decision, problem, work) stay the strongest things on the map: they stand above it as badges.
export const DAY: Theme = {
  name: 'day', sky: 0xcfeaf0, fog: 0xcfeaf0, ground: 0xb5d896, grass: 0xb5d896, water: 0x6cc3cf,
  district: [0xdfe9c8, 0xd6e3bd], wall: 0xf4ead8, wallTop: 0xdccbb0, tower: 0xf8f0e0, roofTower: 0xd1495b,
  road: 0xd9c9a8, roadSel: 0xf2902a, street: [0x0f9e86, 0x2c6fe0], roof: 0xd1495b, trunk: 0xa77b54, tree: 0x7fb069,
  hemiSky: 0xffffff, hemiGround: 0xd6dcc4, hemi: 1.7, sun: 1.95, sunColor: 0xfff6e6, windows: 0x000000,
  zones: [0xf5bd84, 0x9cc8ee, 0xf2a5b2, 0xc3b1ec, 0xf3d873, 0x8fd6c4, 0xefb0d8, 0xbdd66f],
  plots: [0xd9e6bd, 0xe3ecce, 0xecf2dc], paved: [0xe9dfca, 0xdccfb4], hedge: 0x8a9a70, fence: 0xa9a98c, kerb: 0xb7a888, plinth: 0xe3d6bc,
  net: { bridge: 0xe8d6b0, ferry: 0xffffff, avenue: 0xfaf3e3, lane: 0xf6eedc, drive: 0xf1e8d3, kerb: 0xc4b48f, dash: 0xffffff },
  sand: 0xf3dfa8, foam: 0xeafafa, river: 0x4fb0c6, current: 0x9bdbe4,
  deck: 0xe8d6b0, rail: 0xfaf3e3, pillar: 0xbfae8b, toll: 0xfbf3e2, tollRoof: 0xd1495b,
  border: 0xffffff, lot: 0xf5eedd, bush: 0x7fb069,
};

export const NIGHT: Theme = {
  name: 'night', sky: 0x10243a, fog: 0x10243a, ground: 0x2f5248, grass: 0x2f5248, water: 0x174a5e,
  district: [0x3b5a52, 0x36524b], wall: 0x8b8594, wallTop: 0x6f6a7a, tower: 0x938d9c, roofTower: 0x8e3f52,
  road: 0x6d6a72, roadSel: 0xffb547, street: [0x2fd3b4, 0x5a9bff], roof: 0x8e3f52, trunk: 0x5a4636, tree: 0x3f7257,
  hemiSky: 0xb9cdf2, hemiGround: 0x27363a, hemi: 2.3, sun: 1.7, sunColor: 0xc9d3ff, windows: 0xffc96b,
  zones: [0x6d5548, 0x3f5b7a, 0x6e4757, 0x574d7c, 0x68613f, 0x33665f, 0x69476a, 0x53663a],
  plots: [0x3b5a52, 0x446560, 0x4d706b], paved: [0x5b5b66, 0x4f4f5a], hedge: 0x7f9a90, fence: 0x65706f, kerb: 0x6b6b78, plinth: 0x6f6c7a,
  net: { bridge: 0x7a7684, ferry: 0xd2e4ee, avenue: 0x7d7a86, lane: 0x716e7a, drive: 0x676470, kerb: 0x35343f, dash: 0xd2e4ee },
  sand: 0x6f6a55, foam: 0x5d93a6, river: 0x1d5f78, current: 0x3f8ba3,
  deck: 0x7a7684, rail: 0xa09cab, pillar: 0x55525f, toll: 0x938d9c, tollRoof: 0x8e3f52,
  border: 0x8da39e, lot: 0x5f6f70, bush: 0x3f7257,
};

/** Plot colour of an estate `depth` levels below a district of this zone: the same hue, lighter the deeper; null = neutral ground. */
export function zoneTone(theme: Theme, zone: number | null, depth: number): number {
  if (zone === null) return theme.plots[Math.min(2, Math.max(0, depth))];
  const hex = theme.zones[zone % theme.zones.length], k = Math.min(2, Math.max(0, depth)) * (theme.name === 'day' ? 0.15 : 0.1);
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
