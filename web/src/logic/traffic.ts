// Traffic ("Ruch"): data in motion read from the code. Styles of the four kinds, widths by the number of places in the
// code, the lineage of one entity (who writes it into which resource and who reads it back out) and the texts of the
// card. Derived counts are never load: nothing here speaks of volume or congestion. Pure, no three.js.
import type { Traffic, TrafficKind, TrafficMeasured } from '../types';

export const TRAFFIC_STYLE: Record<TrafficKind, { color: number; css: string; label: string; plural: string; what: string }> = {
  request: { color: 0x3b78d8, css: '#3b78d8', label: 'zapytanie', plural: 'zapytania', what: 'zapytania z osiedla, które wywołuje API, przez most do osiedla, które je obsługuje' },
  response: { color: 0xc0418f, css: '#c0418f', label: 'odpowiedź', plural: 'odpowiedzi', what: 'odpowiedzi wracające tą samą drogą do osiedla, które zapytało' },
  write: { color: 0xd9822b, css: '#d9822b', label: 'zapis', plural: 'zapisy', what: 'dostawy do zasobu: osiedle zapisuje dane (np. do bazy)' },
  read: { color: 0x2a9d8f, css: '#2a9d8f', label: 'odczyt', plural: 'odczyty', what: 'urobek wyjeżdżający z zasobu: osiedle czyta dane (np. z bazy)' },
};
export const TRAFFIC_KINDS: TrafficKind[] = ['request', 'response', 'write', 'read'];

/** Band width by the number of places in the code (logarithmic, clamped): a hint of how often, never volume. */
export function trafficWidth(count: number): number {
  return Math.max(0.4, Math.min(1.8, 0.4 + 0.25 * Math.log2(1 + Math.max(0, count))));
}

/**
 * Width a traffic band wants for the summed number of places in the code on a segment (logarithmic; the road-width cap
 * in logic/bands.ts has the last word): a hint of how often, never volume.
 */
export function trafficBandWidth(count: number): number {
  return 0.3 + 0.3 * Math.log2(1 + Math.max(0, count));
}

/** Carts on a line: one to three, by the number of places in the code. */
export const cartsFor = (count: number): number => (count >= 6 ? 3 : count >= 2 ? 2 : 1);

export interface Lineage {
  shapeId: string;
  /** lines carrying the entity: writes into resources, reads out of them, and requests/responses carrying it */
  writes: Traffic[]; reads: Traffic[]; carries: Traffic[];
  /** estates that write it (producers) and read it (consumers), and the resources it is kept in */
  writers: string[]; readers: string[]; resources: string[];
}

/** The traffic that carries one data shape: producers → the resource → consumers (and API lines carrying it). */
export function lineageOf(traffic: Traffic[], shapeId: string): Lineage {
  const on = traffic.filter((t) => t.cargo.includes(shapeId));
  const writes = on.filter((t) => t.kind === 'write'), reads = on.filter((t) => t.kind === 'read');
  const carries = on.filter((t) => t.kind === 'request' || t.kind === 'response');
  const uniq = (xs: (string | null)[]) => [...new Set(xs.filter((x): x is string => !!x))];
  return {
    shapeId, writes, reads, carries,
    writers: uniq(writes.map((t) => t.fromAreaId)), readers: uniq(reads.map((t) => t.toAreaId)),
    resources: uniq([...writes, ...reads].map((t) => t.resourceId)),
  };
}

/** Ids of the lines of a lineage. */
export const lineageIds = (l: Lineage): Set<string> => new Set([...l.writes, ...l.reads, ...l.carries].map((t) => t.id));

const pl = (n: number, one: string, few: string, many: string) => {
  const t = n % 10, h = n % 100;
  return n === 1 ? one : t >= 2 && t <= 4 && (h < 12 || h > 14) ? few : many;
};

/** "Invoice: zapisują 3 osiedla, czytają 5" (or what is known when one side is missing). */
export function lineageCaption(name: string, l: Lineage): string {
  const parts: string[] = [];
  const w = l.writers.length, r = l.readers.length;
  if (w) parts.push(`${w === 1 ? 'zapisuje' : 'zapisują'} ${w} ${pl(w, 'osiedle', 'osiedla', 'osiedli')}`);
  if (r) parts.push(`${r === 1 ? 'czyta' : 'czytają'} ${r}${w ? '' : ' ' + pl(r, 'osiedle', 'osiedla', 'osiedli')}`);
  if (!parts.length && l.carries.length) parts.push(`jedzie w ${l.carries.length} ${pl(l.carries.length, 'linii', 'liniach', 'liniach')} przez mosty`);
  return parts.length ? `${name}: ${parts.join(', ')}` : `${name}: w ruchu odczytanym z kodu nie jedzie nigdzie`;
}

/** Rows of the measured block of a traffic card, or null when nothing is measured (today: always). */
export function measuredRows(m: TrafficMeasured | null): [string, string][] | null {
  if (!m) return null;
  const rows: [string, string][] = [];
  if (m.perMinute !== null) rows.push(['Na minutę', m.perMinute.toLocaleString('pl-PL', { maximumFractionDigits: 1 })]);
  if (m.p95Ms !== null) rows.push(['Czas p95', `${Math.round(m.p95Ms)} ms`]);
  if (m.errorRate !== null) rows.push(['Błędy', `${(m.errorRate * 100).toLocaleString('pl-PL', { maximumFractionDigits: 1 })}%`]);
  return rows.length ? rows : null;
}

/**
 * What a line without cargo is: legitimate, not missing data (a request without a body, a response without a described
 * shape, a write or read whose entities the code does not name). Short form for chips, long for the card.
 */
export const EMPTY_CARGO: Record<TrafficKind, { short: string; long: string }> = {
  request: { short: 'żądanie bez treści', long: 'Żądanie bez treści: wywołanie nie wysyła opisanego ciała (np. GET albo sam adres z parametrami)' },
  response: { short: 'odpowiedź bez opisanego kształtu', long: 'Odpowiedź bez opisanego kształtu: kod nie deklaruje, co wraca (brak schematu odpowiedzi)' },
  write: { short: 'zapis bez nazwanych encji', long: 'Zapis bez nazwanych encji: kod pisze do zasobu, ale nie widać, jakim kształtem danych' },
  read: { short: 'odczyt bez nazwanych encji', long: 'Odczyt bez nazwanych encji: kod czyta z zasobu, ale nie widać, jakim kształtem danych' },
};

/** "3 miejsca w kodzie": the honest reading of a derived count. */
export const placesText = (n: number): string => `${n} ${pl(n, 'miejsce', 'miejsca', 'miejsc')} w kodzie`;

/** Traffic lines of a resource, or of an estate (as sender or receiver). */
export const trafficOfResource = (traffic: Traffic[], resourceId: string): Traffic[] => traffic.filter((t) => t.resourceId === resourceId);
export const trafficOfArea = (traffic: Traffic[], areaIds: (string | null)[]): Traffic[] => {
  const set = new Set(areaIds.filter(Boolean));
  return traffic.filter((t) => (t.fromAreaId && set.has(t.fromAreaId)) || (t.toAreaId && set.has(t.toAreaId)));
};
