// Orders (docs/contract.md, "Orders"): everything the owner ordered from Friday in this project, how far it got and
// whether he has looked at the outcome. The list "Zlecenia" (ui/lists/orderList.ts) and its notifications. Pure, no DOM.

export type OrderPhase = 'queued' | 'running' | 'decision' | 'pr' | 'failed' | 'ready' | 'filed' | 'merged' | 'closed' | 'unchanged' | 'skipped' | 'discarded';
export type OrderGroup = 'check' | 'active' | 'seen';

export interface Order {
  id: string;
  kind: 'assessment' | 'issue';
  title: string;
  /** the file (an estate split: the directory) it was ordered from */
  path: string | null;
  phase: OrderPhase;
  active: boolean;
  detail: string | null;
  issue: { number: number; url: string | null } | null;
  pr: { number: number; url: string | null } | null;
  question: string | null;
  requestedAt: string | null;
  updatedAt: string | null;
  areaId: string | null;
  buildingIds: string[];
  /** sent back when the owner has looked: news since then stays news */
  state: string;
  unseen: boolean;
}
export interface OrderList { available: boolean; reason: string | null; items: Order[] }

const LABEL: Record<OrderPhase, string> = {
  queued: 'w kolejce', running: 'Friday pracuje', decision: 'Friday pyta o decyzję', pr: 'PR czeka na odbiór', failed: 'nie udało się',
  ready: 'ocena gotowa', filed: 'issue założone', merged: 'zmergowane', closed: 'zamknięte', unchanged: 'zakończone bez zmian w kodzie',
  skipped: 'pominięte', discarded: 'odrzucone',
};
const isPhase = (x: unknown): x is OrderPhase => typeof x === 'string' && Object.hasOwn(LABEL, x);

type Loose = Record<string, unknown>;
const obj = (x: unknown): Loose | null => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Loose) : null);
const str = (x: unknown): string | null => (typeof x === 'string' && x ? x : null);
const link = (x: unknown): { number: number; url: string | null } | null => {
  const o = obj(x), url = str(o?.url);
  return o && typeof o.number === 'number' ? { number: o.number, url: url && /^https?:\/\//.test(url) ? url : null } : null;
};

/** `GET .../orders`, tolerant: rows of a phase this client does not know are dropped. */
export function normalizeOrders(v: unknown): OrderList {
  const o = obj(v) ?? {};
  const items = (Array.isArray(o.items) ? o.items : []).flatMap((raw): Order[] => {
    const i = obj(raw), id = str(i?.id);
    if (!i || !id || !isPhase(i.phase)) return [];
    return [{ id, kind: i.kind === 'assessment' ? 'assessment' : 'issue', title: str(i.title) ?? id, path: str(i.path), phase: i.phase, active: i.status === 'active',
      detail: str(i.detail), issue: link(i.issue), pr: link(i.pr), question: str(obj(i.decision)?.question), requestedAt: str(i.requestedAt), updatedAt: str(i.updatedAt),
      areaId: str(i.areaId), buildingIds: Array.isArray(i.buildingIds) ? i.buildingIds.filter((b): b is string => typeof b === 'string') : [],
      state: str(i.state) ?? '', unseen: i.unseen === true }];
  });
  return { available: o.available === true, reason: str(o.reason), items };
}

export const groupOf = (o: Order): OrderGroup => (o.unseen ? 'check' : o.active ? 'active' : 'seen');

/** The three sections of the list; "Do sprawdzenia" and "Sprawdzone" show the latest news first, "W toku" the newest order. */
export function orderGroups(items: readonly Order[]): Record<OrderGroup, Order[]> {
  const out: Record<OrderGroup, Order[]> = { check: [], active: [], seen: [] };
  for (const o of items) out[groupOf(o)].push(o);
  const late = (a: Order, b: Order) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '');
  out.check.sort(late);
  out.seen.sort(late);
  return out;
}

export const tone = (o: Order): 'bad' | 'warn' | 'info' | 'ok' =>
  o.phase === 'failed' ? 'bad' : o.phase === 'decision' ? 'warn' : o.active || o.phase === 'pr' ? 'info' : 'ok';

export function phaseLabel(o: Order): string {
  if (o.phase === 'pr' && o.pr) return `PR #${o.pr.number} czeka na odbiór`;
  if (o.phase === 'merged' && o.pr) return `PR #${o.pr.number} zmergowany`;
  if (o.kind === 'assessment') return ({ queued: 'ocena w kolejce', running: 'AI ocenia…', failed: 'ocena się nie udała' } as Partial<Record<OrderPhase, string>>)[o.phase] ?? LABEL[o.phase];
  return LABEL[o.phase];
}

/** The place with its directory: two layers often have a file of the same name. */
export const placeName = (o: Order): string => o.path?.split('/').slice(-2).join('/') ?? (o.issue ? `#${o.issue.number}` : o.title);

/** Where a click leads: the building, for an estate split the estate; null = no longer on the map. */
export function placeOf(o: Order): { t: 'b' | 'a'; id: string } | null {
  if (o.buildingIds.length) return { t: 'b', id: o.buildingIds[0] };
  return o.areaId ? { t: 'a', id: o.areaId } : null;
}

/** The title without Friday's prefix "Refaktor <file>: ", which repeats the place. */
export const whatOf = (o: Order): string => o.title.replace(/^Refaktor [^:]+: /, '');

export const linkOf = (o: Order): string | null => o.pr?.url ?? o.issue?.url ?? null;

/** Orders that need a look now and did not in the previous list. */
export function news(before: readonly Order[], now: readonly Order[]): Order[] {
  const known = new Set(before.filter((o) => o.unseen).map((o) => o.id + ' ' + o.state));
  return now.filter((o) => o.unseen && !known.has(o.id + ' ' + o.state));
}
