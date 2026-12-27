// The road network in numbers (World.stats.roads): total length for the stats line and a breakdown for its tooltip.
// Pure.
import type { SegmentLevel, WorldStats } from '../types';

const LEVEL_LABEL: Record<SegmentLevel, string> = { bridge: 'mosty', ferry: 'promy', avenue: 'aleje', lane: 'uliczki', drive: 'dojazdy' };

/** Total length (rounded metres) and a tooltip line, or null when the world carries no road stats. */
export function roadLength(roads: WorldStats['roads']): { total: number; title: string } | null {
  if (!roads) return null;
  const parts = (Object.entries(roads.lengthByLevel) as [SegmentLevel, number][]).filter(([, v]) => Number.isFinite(v) && v > 0);
  const total = Math.round(parts.reduce((s, [, v]) => s + v, 0));
  if (!total) return null;
  const by = parts.map(([k, v]) => `${LEVEL_LABEL[k] ?? k} ${Math.round(v).toLocaleString('pl-PL')} m`).join(', ');
  const detour = roads.meanDetour != null && Number.isFinite(roads.meanDetour)
    ? `; trasy średnio ${roads.meanDetour.toLocaleString('pl-PL', { maximumFractionDigits: 2 })}× dłuższe niż w linii prostej` : '';
  return { total, title: `Sieć dróg: ${by}${detour}` };
}
