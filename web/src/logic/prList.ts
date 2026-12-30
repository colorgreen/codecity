// The list "Pull requesty" of the left column: the open PRs with the status the map's markers show (from the insights'
// sites), problems first, then work in progress, then the rest, other people's PRs last; each group newest first as the server sends them. No DOM.
import type { PrSummary, Site, SiteStatus } from '../types';
import { siteFamily } from './mapLayers';
import { norm } from './search';

export interface PrRow { pr: PrSummary; status: SiteStatus | null; group: 'problem' | 'work' | 'other' | 'foreign' }

export function prRows(prs: readonly PrSummary[], sites: ReadonlyMap<string, Pick<Site, 'status'> & { foreign?: boolean }>, query = ''): PrRow[] {
  const words = norm(query.trim()).split(/\s+/).filter(Boolean);
  const order = { problem: 0, work: 1, other: 2, foreign: 3 } as const;
  return prs
    .filter((p) => !words.length || words.every((w) => norm(`#${p.number ?? ''} ${p.number ?? ''} ${p.title} ${p.author}`).includes(w)))
    .map((pr, i) => {
      const site = sites.get(pr.id), st = site?.status ?? null;
      return { row: { pr, status: st, group: site?.foreign ? 'foreign' : st ? siteFamily(st) : 'other' } as PrRow, i };
    })
    .sort((a, b) => order[a.row.group] - order[b.row.group] || a.i - b.i)
    .map((x) => x.row);
}
