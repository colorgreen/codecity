// What a card says by default: a one-line verdict (what it is and its state), at most three reasons with numbers that
// carry a judgement (compared with a limit or with the rest of the project), and the top few items of a list. The
// rest of a card waits behind "Więcej". Pure, no DOM.
import type { Building, Shape } from '../types';

export type Tone = 'bad' | 'warn' | 'ok' | 'info';
export const MAX_REASONS = 3;
export const TOP = 3;

/** The first `n` items (by `score`, highest first, when given) and how many stay hidden. */
export function topN<T>(items: readonly T[], n = TOP, score?: (t: T) => number): { top: T[]; total: number; hidden: number } {
  const list = score ? [...items].sort((a, b) => score(b) - score(a)) : [...items];
  const top = list.slice(0, Math.max(0, n));
  return { top, total: items.length, hidden: Math.max(0, items.length - top.length) };
}

/** At most three reasons, empty ones dropped. */
export function capReasons(list: (string | null | undefined | false)[], max = MAX_REASONS): string[] {
  return list.filter((x): x is string => !!x).slice(0, max);
}

/** Share (0..1) of `values` strictly below `v`. */
export function shareBelow(v: number, values: readonly number[]): number {
  if (!values.length) return 0;
  let n = 0;
  for (const x of values) if (x < v) n++;
  return n / values.length;
}

/** "więcej niż 92% plików" for a share ("najwięcej ze wszystkich plików" at the top), or null when it does not stand
 *  out (below 80%). */
export function standsOut(share: number, of: string): string | null {
  if (share >= 1) return `najwięcej ze wszystkich ${of}`;
  return share >= 0.8 ? `więcej niż ${Math.floor(share * 100)}% ${of}` : null;
}

export const LIMIT_CC = 10;
export const LIMIT_NLOC = 400;
const TONE_WORD: Record<Tone, string> = { bad: 'zły stan', warn: 'do uwagi', ok: 'w porządku', info: '' };
export const toneWord = (t: Tone): string => TONE_WORD[t];

/** Verdict and reasons of a building: complexity and size against the limits, churn against the other files. */
export function buildingBrief(b: Pick<Building, 'nloc' | 'maxCc' | 'churn' | 'flags' | 'shared' | 'usedBy' | 'hasTests' | 'kind'>, all: readonly Pick<Building, 'churn'>[]):
  { tone: Tone; reasons: string[] } {
  const issues: string[] = [];
  if (b.maxCc > LIMIT_CC) issues.push(`Najbardziej złożona funkcja: ${b.maxCc} (limit ${LIMIT_CC})`);
  if (b.nloc > LIMIT_NLOC) issues.push(`${b.nloc} linii (limit ${LIMIT_NLOC})`);
  if (b.flags.includes('cycle')) issues.push('W cyklu importów');
  if (b.flags.includes('layer')) issues.push('Importuje wbrew warstwom');
  const churn = b.churn > 0 ? standsOut(shareBelow(b.churn, all.map((x) => x.churn)), 'plików') : null;
  if (churn) issues.push(`${b.churn} commitów w 60 dni: ${churn}`);
  const notes: string[] = [];
  if (b.shared && b.usedBy.length >= 2) notes.push(`Używany w ${b.usedBy.length} osiedlach: zmiana dotyka ich wszystkich`);
  if (b.hasTests === false && issues.length) notes.push('Bez testów');
  const hard = (b.maxCc > LIMIT_CC ? 1 : 0) + (b.nloc > LIMIT_NLOC ? 1 : 0);
  const tone: Tone = hard >= 2 || issues.length >= 3 ? 'bad' : issues.length ? 'warn' : 'ok';
  return { tone, reasons: capReasons([...issues, ...notes]) };
}

export interface Gauge { label: string; value: string; sub: string; title: string; tone: Tone; /** 0..1 of the bar */ fill: number; /** the bar has its limit marked in the middle */ limit: boolean }

/** The four gauges of a building card: complexity and length against their limits, churn against the other files, tests. */
export function gauges(b: Pick<Building, 'nloc' | 'maxCc' | 'churn' | 'hasTests' | 'annexes'>, all: readonly Pick<Building, 'churn'>[]): Gauge[] {
  const against = (label: string, v: number, limit: number, title: string): Gauge => ({ label, value: String(v), sub: `limit ${limit}`, title, limit: true,
    tone: v > 2 * limit ? 'bad' : v > limit ? 'warn' : 'ok', fill: Math.min(1, v / (2 * limit)) });
  const share = shareBelow(b.churn, all.map((x) => x.churn));
  const tests = b.annexes.filter((a) => a.kind === 'tests').reduce((n, a) => n + (a.count ?? 0), 0);
  const has = b.hasTests === true || tests > 0;
  return [
    against('Złożoność', b.maxCc, LIMIT_CC, 'Złożoność najtrudniejszej funkcji w pliku'),
    against('Linie', b.nloc, LIMIT_NLOC, 'Linie kodu bez komentarzy i pustych'),
    { label: 'Zmiany', value: String(b.churn), sub: 'w 60 dni', title: b.churn ? `Commity w 60 dni; częściej zmieniany niż ${Math.floor(share * 100)}% plików` : 'Bez commitów w 60 dni',
      tone: b.churn && share >= 0.95 ? 'bad' : b.churn && share >= 0.8 ? 'warn' : 'ok', fill: b.churn ? Math.max(0.04, share) : 0, limit: false },
    { label: 'Testy', value: has ? (tests ? String(tests) : 'są') : b.hasTests === false ? 'brak' : '?', sub: has ? (tests ? 'przypadków' : '') : '', title: 'Testy tego pliku',
      tone: has ? 'ok' : b.hasTests === false ? 'bad' : 'info', fill: has ? 1 : 0, limit: false },
  ];
}

/** Verdict and reasons of a data shape: how widely it is used and written, against the other shapes. */
export function shapeBrief(s: Pick<Shape, 'kind' | 'users' | 'writers' | 'readers' | 'fields'>, all: readonly Pick<Shape, 'users'>[], estates: number):
  { tone: Tone; reasons: string[] } {
  const reasons: string[] = [];
  const wide = standsOut(shareBelow(s.users.length, all.map((x) => x.users.length)), 'kształtów');
  if (wide) reasons.push(`Używa go ${s.users.length} plików: ${wide}`);
  if (estates >= 3) reasons.push(`Rozlany na ${estates} osiedla: zmiana pola dotyka ich wszystkich`);
  if (s.kind === 'entity' && s.writers.length >= 3) reasons.push(`Zapisuje go ${s.writers.length} plików: łatwo o niespójne zapisy`);
  if (!s.users.length) reasons.push('Nikt go nie używa');
  const tone: Tone = reasons.length >= 2 ? 'warn' : reasons.length && s.users.length ? 'info' : reasons.length ? 'warn' : 'ok';
  return { tone, reasons: capReasons(reasons) };
}

/** Keys of a field list to show instead of the whole table: primary and foreign keys first, at most `n`. */
export function keyFields<F extends { name: string; pk?: boolean; fk?: string | null }>(fields: readonly F[], n = TOP): F[] {
  const keys = fields.filter((f) => f.pk || f.fk);
  return (keys.length ? keys : fields).slice(0, n);
}

/** Lines touched by a change (additions plus deletions; unknown counts as 0), to pick the biggest changes. */
export function changeSize(c: { additions: number | null; deletions: number | null }): number {
  return (c.additions ?? 0) + (c.deletions ?? 0);
}

const SEV_RANK = { bad: 2, warn: 1, info: 0 } as const;
/** Higher for worse findings, to show the worst first. */
export const sevScore = (e: { severity: 'bad' | 'warn' | 'info' }): number => SEV_RANK[e.severity];
