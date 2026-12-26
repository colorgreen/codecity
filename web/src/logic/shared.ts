// Shared buildings: one file used from several estates. Grouping of its users and an estate's shared dependencies.
import type { Building } from '../types';
import type { AreaTree } from './areas';

/** Number of estates using a building (the banner number and the "Współdzielenie" lens). */
export function shareCount(b: Pick<Building, 'usedBy'>): number { return b.usedBy?.length ?? 0; }

/**
 * A building used from this many estates stands out on the map (plinth, banner, ring). On real projects a quarter of
 * the buildings are `shared` (2+ estates), so the markings are kept for the strongly shared ones; the data stays intact.
 */
export const STRONG_SHARE = 5;
export function isStrongShared(b: Pick<Building, 'usedBy'>): boolean { return shareCount(b) >= STRONG_SHARE; }

export interface UsageGroup { districtId: string | null; areaIds: string[] }

/** The estates of `usedBy` grouped by their district, biggest group first. */
export function groupUsage(usedBy: string[], tree: AreaTree): UsageGroup[] {
  const m = new Map<string | null, string[]>();
  for (const id of usedBy) {
    const d = tree.district(id)?.id ?? null;
    const list = m.get(d) ?? [];
    list.push(id);
    m.set(d, list);
  }
  return [...m].map(([districtId, areaIds]) => ({ districtId, areaIds })).sort((a, b) => b.areaIds.length - a.areaIds.length);
}

/** Buildings used by an importer list, grouped by the importer's deepest estate (for "Używany przez"). */
export function groupImporters(importers: string[], areaOf: (bid: string) => string | undefined): Map<string, string[]> {
  const m = new Map<string, string[]>();
  for (const id of importers) {
    const a = areaOf(id) ?? '';
    const list = m.get(a) ?? [];
    list.push(id);
    m.set(a, list);
  }
  return m;
}

/** Shared buildings used by an estate or any of its sub-estates. */
export function sharedUsedBy(buildings: Building[], tree: AreaTree, areaId: string): Building[] {
  const inside = tree.subtree(areaId);
  return buildings.filter((b) => b.shared && b.usedBy.some((u) => inside.has(u)) && !inside.has(b.areaId))
    .sort((a, b) => shareCount(b) - shareCount(a));
}
