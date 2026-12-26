// Colour lenses for buildings. Colours are plain hex numbers so the logic stays testable without three.
import type { Building, BuildingKind } from '../types';
import { KIND_INFO, KINDS } from './kinds';

export type Lens = 'kind' | 'complexity' | 'size' | 'activity' | 'shared';
export const LENSES: { id: Lens; label: string }[] = [
  { id: 'kind', label: 'Rodzaj' },
  { id: 'complexity', label: 'Złożoność' },
  { id: 'size', label: 'Rozmiar' },
  { id: 'activity', label: 'Aktywność' },
  { id: 'shared', label: 'Współdzielenie' },
];

/** Lens colour of each kind (the model's dominant accent); the models themselves keep their own palettes. */
export const KIND_COLORS: Record<BuildingKind, number> = Object.fromEntries(KINDS.map((k) => [k, KIND_INFO[k].color])) as Record<BuildingKind, number>;
/** Polish label of a kind: model name and file role. */
export const KIND_LABELS: Record<BuildingKind, string> = Object.fromEntries(KINDS.map((k) => [k, `${KIND_INFO[k].name} (${KIND_INFO[k].role})`])) as Record<BuildingKind, string>;

function lerp(a: number, b: number, t: number): number {
  const ar = (a >> 16) & 255, ag = (a >> 8) & 255, ab = a & 255;
  const br = (b >> 16) & 255, bg = (b >> 8) & 255, bb = b & 255;
  const r = Math.round(ar + (br - ar) * t), g = Math.round(ag + (bg - ag) * t), bl = Math.round(ab + (bb - ab) * t);
  return (r << 16) | (g << 8) | bl;
}

/** Three-stop ramp, t in 0..1. */
export function ramp(stops: [number, number, number], t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c < 0.5 ? lerp(stops[0], stops[1], c * 2) : lerp(stops[1], stops[2], (c - 0.5) * 2);
}

export const RAMPS: Record<Exclude<Lens, 'kind'>, [number, number, number]> = {
  complexity: [0x5cb85c, 0xf0c040, 0xd9433a],
  size: [0xd8e6f0, 0x6a9fd0, 0x23407a],
  activity: [0xb9b4ad, 0xc77dd6, 0x7b1fa2],
  shared: [0xd7d2c8, 0xf0b429, 0xc2410c],
};

/** Normalised value 0..1 a building gets under a lens. */
export function lensValue(b: Building, lens: Lens): number {
  switch (lens) {
    case 'complexity': return Math.min(1, Math.max(0, (b.maxCc - 1) / 19)); // 1 .. 20+
    case 'size': return Math.min(1, Math.log10(1 + b.nloc) / Math.log10(1201)); // 0 .. 1200 lines
    case 'activity': return Math.min(1, Math.sqrt(b.churn / 20)); // 0 .. 20 commits
    case 'shared': return Math.min(1, (b.usedBy?.length ?? 0) / 5); // 0 .. 5+ estates
    default: return 0;
  }
}

export function lensColor(b: Building, lens: Lens): number {
  if (lens === 'kind') return KIND_COLORS[b.kind] ?? KIND_COLORS.other;
  return ramp(RAMPS[lens], lensValue(b, lens));
}

export const LENS_LEGEND: Record<Exclude<Lens, 'kind'>, [string, string]> = {
  complexity: ['CC ≤ 1', 'CC ≥ 20'],
  size: ['0 linii', '1200+ linii'],
  activity: ['0 commitów', '20+ commitów (60 dni)'],
  shared: ['tylko swoje osiedle', '5+ osiedli'],
};

export function toCss(c: number): string { return '#' + c.toString(16).padStart(6, '0'); }
