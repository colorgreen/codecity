// The zoning colours of the ground plan: which pastel zone an estate belongs to. Every district has one and its estates
// share it; a district that is only a wrapper (three or more estates inside, like `src`) stays neutral and gives each
// estate its own zone, else half the town would be one colour. A zone comes from the path, so a new directory does not
// recolour the others; neighbours in one parent never share a zone while there are zones left. Pure.
import type { Area } from '../types';

export const ZONES = 8;
export const WRAPPER_MIN = 3;

function hash(s: string): number {
  let x = 2166136261;
  for (let i = 0; i < s.length; i++) x = Math.imul(x ^ s.charCodeAt(i), 16777619);
  return (x ^ (x >>> 15)) >>> 0;
}

/** Zone (0..ZONES-1) of every area; null = neutral ground (a wrapper district). */
export function districtZones(areas: readonly Pick<Area, 'id' | 'parentId' | 'path' | 'cityId' | 'central'>[]): Map<string, number | null> {
  const kids = new Map<string, typeof areas[number][]>(), ids = new Set(areas.map((a) => a.id));
  for (const a of areas) {
    const k = a.parentId && ids.has(a.parentId) ? a.parentId : 'city:' + a.cityId;
    kids.set(k, [...(kids.get(k) ?? []), a]);
  }
  const out = new Map<string, number | null>();
  const inherit = (id: string, zone: number) => { for (const c of kids.get(id) ?? []) { out.set(c.id, zone); inherit(c.id, zone); } };
  const assign = (list: typeof areas) => {
    const used = new Set<number>();
    for (const a of [...list].sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0))) {
      const inside = (kids.get(a.id) ?? []).filter((c) => !c.central);
      if (inside.length >= WRAPPER_MIN && !a.parentId) {
        out.set(a.id, null);
        assign(kids.get(a.id)!);
        continue;
      }
      if (used.size === ZONES) used.clear();
      let z = hash(a.path) % ZONES;
      while (used.has(z)) z = (z + 1) % ZONES;
      used.add(z);
      out.set(a.id, z);
      inherit(a.id, z);
    }
  };
  for (const [k, list] of kids) if (k.startsWith('city:')) assign(list);
  return out;
}
