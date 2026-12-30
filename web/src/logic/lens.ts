// Colour lenses for buildings. Colours are plain hex numbers so the logic stays testable without three.
import type { AreaInsight, AttentionLevel, Building, BuildingKind } from '../types';
import { KIND_INFO, KINDS } from './kinds';

export type Lens = 'kind' | 'complexity' | 'size' | 'activity' | 'shared' | 'critical' | 'agents';
/** Lenses that need the owner's view (insights); offered only when the server has it. */
export const INSIGHT_LENSES: { id: Lens; label: string }[] = [
  { id: 'critical', label: 'Krytyczność' },
  { id: 'agents', label: 'Koszt agentów' },
];
export function isInsightLens(l: Lens): l is 'critical' | 'agents' { return l === 'critical' || l === 'agents'; }
export const LENSES: { id: Lens; label: string }[] = [
  { id: 'kind', label: 'Rodzaj' },
  { id: 'complexity', label: 'Złożoność' },
  { id: 'size', label: 'Rozmiar' },
  { id: 'activity', label: 'Aktywność' },
  { id: 'shared', label: 'Współdzielenie' },
];

/** Lens colour of each kind (the muted roof accent of its grey model). */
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

export const RAMPS: Record<Exclude<Lens, 'kind' | 'critical'>, [number, number, number]> = {
  agents: [0xe9edf1, 0x86a6c9, 0x24467a],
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
  if (lens === 'kind' || lens === 'critical' || lens === 'agents') return KIND_COLORS[b.kind] ?? KIND_COLORS.other;
  return ramp(RAMPS[lens], lensValue(b, lens));
}

export const LENS_LEGEND: Record<Exclude<Lens, 'kind' | 'critical'>, [string, string]> = {
  agents: ['bez pracy agentów', 'najwięcej kosztu i poprawek'],
  complexity: ['CC ≤ 1', 'CC ≥ 20'],
  size: ['0 linii', '1200+ linii'],
  activity: ['0 commitów', '20+ commitów (60 dni)'],
  shared: ['tylko swoje osiedle', '5+ osiedli'],
};

export function toCss(c: number): string { return '#' + c.toString(16).padStart(6, '0'); }

// ---- owner's view lenses

/** Signal colours of the attention levels (also used by markers and chips). Everything that is not a signal is calm. */
/** Strong colours: map markers and badges. */
export const MARKER_COLORS: Record<AttentionLevel, number> = { critical: 0xc8372d, bad: 0xe07b28, watch: 0xc9a640, ok: 0xb9b1a2 };
/** Softer colours for buildings and ground under "Krytyczność", so the markers above them keep their contrast. */
export const LEVEL_COLORS: Record<AttentionLevel, number> = { critical: 0xeaa092, bad: 0xf4d0ad, watch: 0xf1ede2, ok: 0xf4f3f0 };
/** Buildings outside every ranked estate. */
export const UNRANKED = 0xefeeea;
const GROUND_MIX: Record<AttentionLevel, number> = { critical: 0.6, bad: 0.42, watch: 0.28, ok: 0 };

/** Building colour under "Krytyczność" (level of its estate) or "Koszt agentów" (sequential scale of its estate). */
export function insightBuildingColor(lens: 'critical' | 'agents', estate: AreaInsight | null, work: Map<string, number> | null): number {
  if (!estate) return UNRANKED;
  // buildings carry the level a little lighter than their plate, so the white models still read on a tinted estate
  if (lens === 'critical') return lerp(LEVEL_COLORS.ok, LEVEL_COLORS[estate.level], 0.6);
  const v = work?.get(estate.areaId) ?? 0;
  return v > 0 ? ramp(RAMPS.agents, v) : UNRANKED;
}

/** Ground tint of a plot: target colour and how strongly it replaces the plot's own colour (0 = keep). */
export function insightGroundColor(lens: 'critical' | 'agents', estate: AreaInsight | null, work: Map<string, number> | null): { color: number; mix: number } | null {
  if (!estate) return null;
  if (lens === 'critical') return GROUND_MIX[estate.level] ? { color: LEVEL_COLORS[estate.level], mix: GROUND_MIX[estate.level] } : null;
  const v = work?.get(estate.areaId) ?? 0;
  return v > 0 ? { color: ramp(RAMPS.agents, v), mix: 0.35 + 0.4 * v } : null;
}
