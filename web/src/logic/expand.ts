// "Zaproponuj rozbudowę" (docs/contract.md, "Expanding an estate"): the server's proposal of how an estate takes its
// annexes in, its words on the card and what the map outlines before and after. Pure logic.
import type { Area, Rect, World } from '../types';
import type { EmptyLot } from './after';
import { CHANGE_STYLE } from './changes';
import { count as n } from './plural';

export type ExpandMode = 'inside' | 'free' | 'push';
export type ExpandView = 'przed' | 'po';
export interface EstateRef { id: string; path: string; name: string }

export interface Expansion {
  areaId: string; path: string; name: string;
  /** the world the proposal was made on; accepting it sends this back */
  stamp: string;
  mode: ExpandMode;
  /** files coming in from the annexes */
  files: number;
  spareLots: number;
  grow: { w: number; d: number };
  annexes: (EstateRef & { files: number })[];
  /** new subdirectories that become estates inside it */
  subEstates: EstateRef[];
  /** estates around it that grow with it */
  grown: EstateRef[];
  /** estates that make room, and by how much */
  shifted: (EstateRef & { dx: number; dz: number })[];
  shiftedResources: number;
  /** all buildings that stand elsewhere than today (with those of the annexes) */
  movedBuildings: number;
}

export interface ExpansionProposal { expansion: Expansion; world: World }

type Loose = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const list = (v: unknown): Loose[] => (Array.isArray(v) ? v.filter((x): x is Loose => !!x && typeof x === 'object') : []);
const ref = (v: Loose): EstateRef => ({ id: str(v.id), path: str(v.path), name: str(v.name) || str(v.path) });

export function normalizeExpansion(v: unknown): Expansion {
  const e = (v ?? {}) as Loose, g = (e.grow ?? {}) as Loose;
  return {
    areaId: str(e.areaId), path: str(e.path), name: str(e.name) || str(e.path), stamp: str(e.stamp),
    mode: e.mode === 'inside' || e.mode === 'push' ? e.mode : 'free',
    files: num(e.files), spareLots: num(e.spareLots), grow: { w: num(g.w), d: num(g.d) },
    annexes: list(e.annexes).map((a) => ({ ...ref(a), files: num(a.files) })),
    subEstates: list(e.subEstates).map(ref), grown: list(e.grown).map(ref),
    shifted: list(e.shifted).map((s) => ({ ...ref(s), dx: num(s.dx), dz: num(s.dz) })),
    shiftedResources: num(e.shiftedResources), movedBuildings: num(e.movedBuildings),
  };
}


/** The state in one line: does anything outside the estate move. */
export function expandVerdict(e: Expansion): { text: string; tone: 'ok' | 'warn' } {
  if (!e.shifted.length && !e.shiftedResources) return { text: 'Nic poza aneksami się nie przesuwa', tone: 'ok' };
  const what = [e.shifted.length ? n(e.shifted.length, 'osiedle', 'osiedla', 'osiedli') : '', e.shiftedResources ? n(e.shiftedResources, 'zasób', 'zasoby', 'zasobów') : ''].filter(Boolean);
  return { text: `Przesuwa: ${what.join(' i ')}`, tone: 'warn' };
}

/** At most three lines of what happens, in plain words. */
export function expandFacts(e: Expansion): string[] {
  const out = [e.files ? `${n(e.annexes.length, 'aneks znika', 'aneksy znikają', 'aneksów znika')}: ${n(e.files, 'plik wraca', 'pliki wracają', 'plików wraca')} do osiedla`
    : `${n(e.annexes.length, 'pusty aneks znika', 'puste aneksy znikają', 'pustych aneksów znika')}`];
  const g = [e.grow.w >= 0.5 ? `${Math.round(e.grow.w)} m wszerz` : '', e.grow.d >= 0.5 ? `${Math.round(e.grow.d)} m w głąb` : ''].filter(Boolean).join(' i ');
  const along = e.grown.length ? ` (razem z: ${e.grown.map((x) => x.name).join(', ')})` : '';
  out.push((g ? `Osiedle rośnie o ${g}${along}` : 'Osiedle nie rośnie: pliki mieszczą się w wolnym miejscu') + (e.spareLots ? `, z zapasem na ${n(e.spareLots, 'nowy plik', 'nowe pliki', 'nowych plików')}` : ''));
  const others = Math.max(0, e.movedBuildings - e.files);
  if (others) out.push(`${n(others, 'inny budynek zmienia', 'inne budynki zmieniają', 'innych budynków zmienia')} miejsce`);
  return out;
}

/** "18 m na wschód, 20 m na północ" (x grows east, z grows south). */
export function shiftText(s: { dx: number; dz: number }): string {
  const part = (v: number, pos: string, neg: string) => (Math.abs(v) >= 0.5 ? `${Math.round(Math.abs(v))} m na ${v > 0 ? pos : neg}` : '');
  return [part(s.dx, 'wschód', 'zachód'), part(s.dz, 'południe', 'północ')].filter(Boolean).join(', ');
}

export const EXPAND_COLORS = { estate: CHANGE_STYLE.added.color, annex: CHANGE_STYLE.renamed.color, shifted: CHANGE_STYLE.modified.color };

export interface ExpandMarks { areas: Area[]; colors: Map<string, number>; empty: EmptyLot[] }

/**
 * What the map outlines. Before: the annexes (yellow), the estate (green) and the estates that will make room (blue).
 * After: the grown estate with its new sub-estates, the estates at their new places, and a faint yellow outline where
 * each annex and each shifted estate stands today.
 */
export function expandMarks(e: Expansion, view: ExpandView, before: { areas: readonly Area[] }, after: { areas: readonly Area[] }): ExpandMarks {
  const colors = new Map<string, number>([[e.areaId, EXPAND_COLORS.estate]]);
  for (const s of e.shifted) colors.set(s.id, EXPAND_COLORS.shifted);
  for (const a of view === 'po' ? e.subEstates : e.annexes) colors.set(a.id, view === 'po' ? EXPAND_COLORS.estate : EXPAND_COLORS.annex);
  const areas = (view === 'po' ? after : before).areas.filter((a) => colors.has(a.id));
  if (view === 'przed') return { areas, colors, empty: [] };
  const old = new Map(before.areas.map((a) => [a.id, a.rect as Rect]));
  const empty = [...e.annexes, ...e.shifted].flatMap((a): EmptyLot[] => { const r = old.get(a.id); return r ? [{ path: a.id, status: 'renamed', rect: r }] : []; });
  return { areas, colors, empty };
}
