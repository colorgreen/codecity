// "Co się zmieniło" (docs/contract.md, "What changed since the last visit"): the commit the owner saw last (kept in this
// browser), the server's answer and its words. No DOM here.
import { normalizePlan } from '../data/normalize';
import type { PlanChanges } from '../types';
import { count } from './plural';

export interface Place { path: string; symbol: string | null; buildingId: string | null; prs: number[] }
export interface Move { kind: 'class' | 'function'; name: string; from: Place; to: Place; prs: number[] }
export interface WhatChanged {
  from: string; to: string; note: string | null; commits: number; filesChanged: number;
  prs: { number: number | null; title: string; sha: string; at: string }[];
  moves: Move[]; classesAdded: Place[]; classesRemoved: Place[]; filesAdded: Place[]; filesRemoved: Place[];
  filesMoved: (Place & { from: string })[];
  areasAdded: { path: string; areaId: string | null }[]; areasRemoved: { path: string; areaId: string | null }[];
  /** how many there are of each list (the lists are capped) */
  totals: Record<string, number>;
  plan: PlanChanges | null;
}
/** Since when: the last visit (a commit) or the last days. */
export type Since = { sha: string } | { days: number };
export const PERIODS = [1, 7, 30] as const;
export const periodLabel = (d: number): string => (d === 1 ? 'ostatnia doba' : `ostatnie ${d} dni`);

// -- the commit seen last --------------------------------------------------------------------------------------------
export interface KV { getItem(k: string): string | null; setItem(k: string, v: string): void }
const seenKey = (project: string) => 'codecity:seen:' + project;
export function readSeen(s: KV | null, project: string): string | null { try { return s?.getItem(seenKey(project)) || null; } catch { return null; } }
export function saveSeen(s: KV | null, project: string, sha: string): void { try { if (sha) s?.setItem(seenKey(project), sha); } catch { /* private window */ } }

// -- words ---------------------------------------------------------------------------------------------------------------
/** "3 PR-y, 12 plików, 2 przeniesienia, 1 nowe osiedle": only what there is. */
export function headline(w: WhatChanged): string {
  const n = (k: string) => w.totals[k] ?? 0, prs = w.prs.filter((p) => p.number !== null).length;
  const deps = w.plan?.dependencies.length ?? 0;
  const parts = [
    // the list of commits is capped: then the commits are counted, not the PRs
    w.commits > w.prs.length || !prs ? count(w.commits, 'commit', 'commity', 'commitów') : count(prs, 'PR', 'PR-y', 'PR-ów'),
    count(w.filesChanged, 'plik', 'pliki', 'plików'),
    n('moves') + n('filesMoved') ? count(n('moves') + n('filesMoved'), 'przeniesienie', 'przeniesienia', 'przeniesień') : '',
    n('areasAdded') ? count(n('areasAdded'), 'nowe osiedle', 'nowe osiedla', 'nowych osiedli') : '',
    deps ? count(deps, 'zmieniona zależność', 'zmienione zależności', 'zmienionych zależności') : ''];
  return parts.filter(Boolean).join(', ');
}
export const isEmpty = (w: WhatChanged): boolean => w.commits === 0;
export const prText = (prs: number[]): string => prs.map((n) => '#' + n).join(', ');

/** Where a moved definition stood and stands: the class when it has one, else the file. */
export function moveText(m: Move): { from: string; to: string } {
  const owner = (p: Place) => (p.symbol?.includes('.') ? p.symbol.slice(0, p.symbol.lastIndexOf('.')) : null);
  const a = owner(m.from), b = owner(m.to), file = (p: string) => p.split('/').slice(/\/(__init__\.py|index\.\w+)$/.test(p) ? -2 : -1).join('/');
  // the same file name in two directories says nothing: then the directories do
  const same = m.from.path !== m.to.path && file(m.from.path) === file(m.to.path);
  const say = (p: Place, o: string | null) => (o ? `${o} (${same ? p.path : file(p.path)})` : same ? p.path : file(p.path));
  return { from: say(m.from, a), to: say(m.to, b) };
}

// -- normalisation -------------------------------------------------------------------------------------------------------
type Loose = Record<string, unknown>;
const obj = (v: unknown): Loose => (v && typeof v === 'object' ? (v as Loose) : {});
const arr = (v: unknown): Loose[] => (Array.isArray(v) ? v.map(obj) : []);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const orNull = (v: unknown): string | null => str(v) || null;
const int = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const nums = (v: unknown): number[] => (Array.isArray(v) ? v.filter((x): x is number => typeof x === 'number') : []);
const place = (v: unknown): Place => { const p = obj(v); return { path: str(p.path), symbol: orNull(p.symbol), buildingId: orNull(p.buildingId), prs: nums(p.prs) }; };
const area = (v: Loose) => ({ path: str(v.path), areaId: orNull(v.areaId) });

export function normalizeWhatChanged(v: unknown): WhatChanged {
  const w = obj(v), places = (k: string) => arr(w[k]).map(place);
  return {
    from: str(w.from), to: str(w.to), note: orNull(w.note), commits: int(w.commits), filesChanged: int(w.filesChanged),
    prs: arr(w.prs).map((p) => ({ number: typeof p.number === 'number' ? p.number : null, title: str(p.title), sha: str(p.sha), at: str(p.at) })),
    moves: arr(w.moves).map((m) => ({ kind: m.kind === 'class' ? 'class' : 'function', name: str(m.name), from: place(m.from), to: place(m.to), prs: nums(m.prs) })),
    classesAdded: places('classesAdded'), classesRemoved: places('classesRemoved'), filesAdded: places('filesAdded'), filesRemoved: places('filesRemoved'),
    filesMoved: arr(w.filesMoved).map((f) => ({ ...place(f), from: str(f.from) })),
    areasAdded: arr(w.areasAdded).map(area), areasRemoved: arr(w.areasRemoved).map(area),
    totals: Object.fromEntries(Object.entries(obj(w.totals)).map(([k, n]) => [k, int(n)])), plan: normalizePlan(w.plan),
  };
}
