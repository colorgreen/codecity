// The list "Pull requesty" of the left column: the open PRs with the status the map's markers show (from the insights'
// sites), problems first, then work in progress, then the rest; each group newest first as the server sends them. No DOM.
import type { PrSummary, Site, SiteStatus } from '../types';
import { siteFamily } from './mapLayers';
import { norm } from './search';

export interface PrRow { pr: PrSummary; status: SiteStatus | null; group: 'problem' | 'work' | 'other' }

export function prRows(prs: readonly PrSummary[], sites: ReadonlyMap<string, Pick<Site, 'status'>>, query = ''): PrRow[] {
  const words = norm(query.trim()).split(/\s+/).filter(Boolean);
  const order = { problem: 0, work: 1, other: 2 } as const;
  return prs
    .filter((p) => !words.length || words.every((w) => norm(`#${p.number ?? ''} ${p.number ?? ''} ${p.title} ${p.author}`).includes(w)))
    .map((pr, i) => {
      const st = sites.get(pr.id)?.status ?? null;
      return { row: { pr, status: st, group: st ? siteFamily(st) : 'other' } as PrRow, i };
    })
    .sort((a, b) => order[a.row.group] - order[b.row.group] || a.i - b.i)
    .map((x) => x.row);
}
