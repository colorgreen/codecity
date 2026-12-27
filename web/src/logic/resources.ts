// Resources on the map: what each kind is called and means in Polish, how a link is drawn (width by reads and writes,
// direction by what dominates, the warning colour for `bypass`) and which links a selection lights up. Pure.
import type { Resource, ResourceKind, ResourceLink } from '../types';

export const RESOURCE_INFO: Record<ResourceKind, { place: string; what: string; ore: string }> = {
  database: { place: 'kopalnia', what: 'baza danych, z której kod czyta i do której pisze', ore: 'encje' },
  files: { place: 'kamieniołom', what: 'system plików używany jako magazyn danych', ore: 'pliki' },
  cache: { place: 'lodownia', what: 'pamięć podręczna (cache, klucz–wartość)', ore: 'wpisy' },
  queue: { place: 'poczta', what: 'kolejka wiadomości (broker)', ore: 'wiadomości' },
  mail: { place: 'gołębnik', what: 'wiadomości do ludzi (e-mail, czat)', ore: 'wiadomości' },
  external: { place: 'przystań', what: 'system zewnętrzny, z którym kod rozmawia', ore: 'zapytania' },
  storage: { place: 'spiżarnia', what: 'pamięć przeglądarki (localStorage, IndexedDB)', ore: 'wpisy' },
};

export const LINK_COL = { plain: 0x2a9d8f, bypass: 0xe0453a } as const;

/** Width of a link on the ground: grows with its reads and writes, from 1.1 to about 3 m. */
export const linkWidth = (l: Pick<ResourceLink, 'reads' | 'writes' | 'buildings'>): number =>
  Math.min(3.2, 1.1 + 0.55 * Math.log2(1 + l.reads + l.writes + l.buildings));

/** Which way a link's arrows point along its points (which start at the resource): out for reads, in for writes. */
export const linkDirection = (l: Pick<ResourceLink, 'reads' | 'writes'>): 'out' | 'in' => (l.writes > l.reads ? 'in' : 'out');

/** Links shown for a selection: all of a selected resource, or the ones of a selected estate's top-level area. */
export function linksFor(resources: Resource[], sel: { resourceId?: string | null; topAreaId?: string | null }): { resource: Resource; link: ResourceLink }[] {
  const out: { resource: Resource; link: ResourceLink }[] = [];
  for (const r of resources) for (const link of r.links) {
    if (link.points.length < 2) continue;
    if (sel.resourceId === r.id || (sel.topAreaId && link.areaId === sel.topAreaId)) out.push({ resource: r, link });
  }
  return out;
}

/** Top using areas of a resource, busiest first. */
export function topUsers(r: Resource, n = 5): ResourceLink[] {
  return [...r.links].sort((a, b) => b.reads + b.writes + b.buildings - (a.reads + a.writes + a.buildings)).slice(0, n);
}
