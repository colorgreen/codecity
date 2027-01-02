// The tree of directory estates (World.areas): lookups, nesting levels and the level of detail of their name labels.
// Pure, no three.js.
import type { Area, Building } from '../types';

export type AreaLevel = 'district' | 'estate' | 'mini';

/** depth 0 = district, 1 = estate, 2 and deeper = mini estate. */
export function areaLevel(depth: number): AreaLevel {
  return depth <= 0 ? 'district' : depth === 1 ? 'estate' : 'mini';
}

/** The server's overflow block of a full directory: same path as the directory, name ends in " (aneks)", at the city edge. */
export function isAnnex(a: Pick<Area, 'name'>): boolean { return a.name.endsWith(' (aneks)'); }

/** The estate an annex belongs to: its directory's own area, else the area of the nearest directory above (the server's rule). */
export function annexOwner<T extends Pick<Area, 'name' | 'path' | 'cityId'>>(areas: readonly T[], a: T): T | null {
  let best: T | null = null;
  for (const m of areas) {
    if (m.cityId !== a.cityId || isAnnex(m) || !(m.path === a.path || !m.path || a.path.startsWith(m.path + '/'))) continue;
    if (!best || m.path.length > best.path.length) best = m;
  }
  return best;
}

/** The annexes of an estate. */
export function annexesOf<T extends Pick<Area, 'id' | 'name' | 'path' | 'cityId'>>(areas: readonly T[], estateId: string): T[] {
  return areas.filter((a) => isAnnex(a) && annexOwner(areas, a)?.id === estateId);
}

/** Nesting depth used for labels: an annex stands at estate level, not at district level, even when it has no parent. */
export function labelDepth(a: Pick<Area, 'name' | 'depth'>): number { return isAnnex(a) && a.depth < 1 ? 1 : a.depth; }

export const LEVEL_NAME: Record<AreaLevel, string> = { district: 'dzielnica', estate: 'osiedle', mini: 'mini-osiedle' };
export const LEVEL_NAME_CAP: Record<AreaLevel, string> = { district: 'Dzielnica', estate: 'Osiedle', mini: 'Mini-osiedle' };

/**
 * Level of detail of the area names: a name shows once its plot is at least this big on screen (px), so district
 * names read from far, estate names at medium distance and mini-estate names only close up.
 */
export const LABEL_MIN_PX: Record<AreaLevel, number> = { district: 60, estate: 190, mini: 260 };

/**
 * Whether an area's name label is wanted at this zoom. `px` is the plot's on-screen size, `viewPx` the size of the
 * viewport: an estate that fills the whole screen (you are standing in it) drops its name; a district keeps it.
 */
export function areaLabelWanted(depth: number, px: number, viewPx: number): boolean {
  const lvl = areaLevel(depth);
  if (px < LABEL_MIN_PX[lvl]) return false;
  return lvl === 'district' || px < viewPx * 1.8;
}

export class AreaTree {
  byId = new Map<string, Area>();
  private kids = new Map<string, Area[]>();
  private roots = new Map<string, Area[]>();
  private direct = new Map<string, string[]>();
  private subtreeCache = new Map<string, Set<string>>();

  constructor(public areas: Area[], buildings: Pick<Building, 'id' | 'areaId'>[] = []) {
    for (const a of areas) this.byId.set(a.id, a);
    for (const a of areas) {
      const p = a.parentId && this.byId.has(a.parentId) ? a.parentId : null;
      const map = p ? this.kids : this.roots;
      const key = p ?? a.cityId;
      const list = map.get(key) ?? [];
      list.push(a);
      map.set(key, list);
    }
    for (const b of buildings) {
      const list = this.direct.get(b.areaId) ?? [];
      list.push(b.id);
      this.direct.set(b.areaId, list);
    }
  }

  area(id: string | null | undefined): Area | undefined { return id ? this.byId.get(id) : undefined; }
  children(id: string): Area[] { return this.kids.get(id) ?? []; }
  /** Districts (depth-0 areas) of a city. */
  districts(cityId: string): Area[] { return this.roots.get(cityId) ?? []; }
  /** Buildings standing directly in the area (not in a sub-estate). */
  directBuildings(id: string): string[] { return this.direct.get(id) ?? []; }

  /** Chain from the district down to the area itself. */
  chain(id: string | null | undefined): Area[] {
    const out: Area[] = [];
    const seen = new Set<string>();
    let a = this.area(id);
    while (a && !seen.has(a.id)) { seen.add(a.id); out.unshift(a); a = this.area(a.parentId); }
    return out;
  }

  /** Ids of the area and all its sub-estates. */
  subtree(id: string): Set<string> {
    const hit = this.subtreeCache.get(id);
    if (hit) return hit;
    const out = new Set<string>();
    const walk = (x: string) => { if (out.has(x)) return; out.add(x); for (const c of this.children(x)) walk(c.id); };
    if (this.byId.has(id)) walk(id);
    this.subtreeCache.set(id, out);
    return out;
  }

  contains(ancestorId: string, areaId: string | null | undefined): boolean {
    return !!areaId && this.subtree(ancestorId).has(areaId);
  }

  /** Every building of the area's subtree. */
  buildingsIn(id: string): string[] {
    const out: string[] = [];
    for (const a of this.subtree(id)) out.push(...this.directBuildings(a));
    return out;
  }

  /** The depth-0 ancestor (district) of an area. */
  district(id: string | null | undefined): Area | undefined { return this.chain(id)[0]; }

  /** "katalog › lista" style breadcrumb of an area. */
  label(id: string | null | undefined): string { return this.chain(id).map((a) => a.name).join(' › '); }
}
