// How far a pull request reaches (docs/contract.md, "Pull requests: the network"): the files it changes, the estates they
// stand in, and the files around them that import them or that they import. The verdict compares the number of estates
// with what a PR of this project usually touches. Pure.
import type { Road } from '../types';
import { plural } from './plural';

export interface PrScope {
  files: number; estates: number;
  /** files outside the PR that import a changed file, and the ones the changed files import */
  usedBy: number; uses: number;
  /** estates of the files around it that the PR itself does not touch */
  around: number;
  level: 'small' | 'usual' | 'large';
  why: string;
}

/** Estates touched by a PR of a project without a known median. */
const USUAL = 3;
/** More changed files than this is a large PR whatever its estates. */
export const LARGE_FILES = 40;
const SMALL_FILES = 10;

/**
 * `changed`: buildings of the changed files; `files`: all changed files (new and unplaced ones too); `areas`: estates of
 * the changed files, new ones included; `median`: estates a PR of this project usually touches (0 or null: unknown).
 */
export function prScope(changed: ReadonlySet<string>, files: number, areas: ReadonlySet<string>, roads: Pick<Road, 'from' | 'to'>[],
  areaOf: (bid: string) => string | undefined, median: number | null): PrScope {
  const usedBy = new Set<string>(), uses = new Set<string>(), around = new Set<string>();
  for (const r of roads) {
    const f = changed.has(r.from), t = changed.has(r.to);
    if (f === t) continue;
    const other = f ? r.to : r.from;
    (f ? uses : usedBy).add(other);
    const a = areaOf(other);
    if (a && !areas.has(a)) around.add(a);
  }
  const base = median && median > 0 ? median : USUAL, n = areas.size;
  const norm = median && median > 0 ? `zwykle PR rusza ${median.toLocaleString('pl-PL')} ${plural(Math.round(median), 'osiedle', 'osiedla', 'osiedli')}` : null;
  const level = files > LARGE_FILES || n > Math.max(USUAL, base * 2) ? 'large' : n <= base && files <= SMALL_FILES ? 'small' : 'usual';
  const why = level === 'large' && files > LARGE_FILES ? `ponad ${LARGE_FILES} zmienionych plików` : norm ?? '';
  return { files, estates: n, usedBy: usedBy.size, uses: uses.size, around: around.size, level, why };
}

export const SCOPE_LABEL: Record<PrScope['level'], string> = { small: 'mały', usual: 'zwykły', large: 'duży' };

/** The two lines of the card: what changes, and what stands around it. */
export function scopeText(s: PrScope): { head: string; around: string } {
  const head = `${s.files} ${plural(s.files, 'plik', 'pliki', 'plików')} w ${s.estates} ${plural(s.estates, 'osiedlu', 'osiedlach', 'osiedlach')}${s.why ? ` (${s.why})` : ''}`;
  if (!s.usedBy && !s.uses) return { head, around: 'Żaden inny plik nie jest z nimi połączony importem.' };
  const parts = [s.usedBy ? `używa ich ${s.usedBy} ${plural(s.usedBy, 'plik', 'pliki', 'plików')}` : 'nikt spoza PR-a ich nie używa',
    s.uses ? `same korzystają z ${s.uses} ${plural(s.uses, 'pliku', 'plików', 'plików')}` : ''];
  const t = parts.filter(Boolean).join(', ') + (s.around ? `; sieć sięga jeszcze ${s.around} ${plural(s.around, 'osiedla', 'osiedli', 'osiedli')}` : '; wszystko w tych samych osiedlach');
  return { head, around: t[0].toUpperCase() + t.slice(1) + '.' };
}
