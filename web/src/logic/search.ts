// Search over a world: buildings, estates, gates, endpoints, data shapes, resources and abstractions; plus the classes,
// interfaces, functions and methods of `GET .../symbols` (fetched on the first focus) and the use cases ("Procesy").
// Pure: the box (ui/searchBox.ts) turns a hit into a pick (`pickIntent`).
import { annexSearchText } from './homestead';
import type { World } from '../types';
import { KIND_INFO, kindSearchText } from './kinds';
import { LEVEL_NAME, areaLevel } from './areas';
import { RESOURCE_INFO } from './resources';
import { KIND_WORD } from './abstractions';
import { KIND_LABEL, type UseCase } from './usecases';
import type { Sel, SelType } from '../app/state';

export type SymbolKind = 'class' | 'interface' | 'function' | 'method';
export type HitType = 'building' | 'area' | 'gate' | 'endpoint' | 'shape' | 'resource' | 'abstraction' | 'usecase' | SymbolKind;
export interface SearchEntry {
  type: HitType; id: string; label: string; sub: string; text: string;
  /** the building a class, function or abstraction stands in, and its line */
  bid?: string; line?: number;
  /** normalised label and its last dotted part (`StackPack.detect` -> `detect`), filled lazily */
  key?: string; tail?: string;
}
export interface SearchHit extends SearchEntry { score: number }

/** Answer of `GET .../symbols` (docs/contract.md "Symbols"). */
export interface SymbolIndex {
  sha: string;
  files: [path: string, buildingId: string][];
  symbols: [name: string, kind: SymbolKind, fileIndex: number, line: number][];
  truncated: boolean;
}

const TYPE_LABEL: Record<HitType, string> = {
  building: 'budynek', area: 'osiedle', gate: 'brama', endpoint: 'furtka', shape: 'ładunek', resource: 'zasób',
  abstraction: 'abstrakcja', usecase: 'proces', class: 'klasa', interface: 'interfejs', function: 'funkcja', method: 'metoda',
};
export function typeLabel(t: HitType): string { return TYPE_LABEL[t]; }

/** Equal scores: files first, then the declarations a name most likely means. */
const TYPE_RANK: Record<HitType, number> = {
  building: 0.9, class: 0.8, interface: 0.7, abstraction: 0.65, area: 0.6, function: 0.5, endpoint: 0.45, gate: 0.4,
  usecase: 0.35, shape: 0.3, method: 0.25, resource: 0.2,
};

export function norm(s: string): string {
  return s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ł/g, 'l');
}

export function buildIndex(world: World): SearchEntry[] {
  const out: SearchEntry[] = [];
  for (const b of world.buildings) {
    // the kind's Polish name and role are searchable too ("kościół", "młyn", "endpointy")
    out.push({ type: 'building', id: b.id, label: b.name, sub: `${KIND_INFO[b.kind]?.name ?? 'dom'} · ${b.path}`, text: norm(`${b.path} ${kindSearchText(b.kind)}${b.annexes?.length ? ' ' + annexSearchText(b) : ''}`) });
  }
  for (const g of world.gates) {
    out.push({ type: 'gate', id: g.id, label: g.name, sub: `${g.endpoints.length} furtek`, text: norm(g.name) });
    for (const e of g.endpoints) {
      out.push({
        type: 'endpoint', id: e.id, label: `${e.method} ${e.path}`, sub: `${g.name} · ${e.function}`,
        text: norm(`${e.method} ${e.path} ${e.function}`),
      });
    }
  }
  const SHAPE: Record<string, string> = { entity: 'encja', schema: 'schemat', type: 'typ' };
  for (const s of world.shapes) {
    out.push({ type: 'shape', id: s.id, label: s.name, sub: `${SHAPE[s.kind] ?? 'ładunek'} · ${s.file}`, text: norm(`${s.name} ${SHAPE[s.kind] ?? ''} ladunek`) });
  }
  for (const r of world.resources ?? []) {
    const place = RESOURCE_INFO[r.kind].place;
    out.push({ type: 'resource', id: r.id, label: r.name, sub: `${place} · ${r.tech ?? r.kind}`, text: norm(`${r.name} ${place} ${r.kind} ${r.tech ?? ''} zasob`) });
  }
  for (const a of world.abstractions ?? []) {
    // an abstraction in a file that is no building is shown on its first implementation
    const bid = a.buildingId ?? a.implementations.find((i) => i.buildingId)?.buildingId ?? undefined;
    if (!bid) continue;
    const word = KIND_WORD[a.kind] ?? 'abstrakcja';
    out.push({ type: 'abstraction', id: a.id, label: a.name, sub: `${word} · ${a.path}${a.line ? ':' + a.line : ''}`, text: norm(`${a.name} ${a.path} ${word} abstrakcja`),
      bid, line: a.buildingId && a.line ? a.line : undefined });
  }
  for (const a of world.areas) {
    const lvl = LEVEL_NAME[areaLevel(a.depth)];
    out.push({ type: 'area', id: a.id, label: a.name, sub: `${lvl} · ${a.path || a.name} · ${a.buildings} bud.`, text: norm(`${a.path} ${a.name} ${lvl} osiedle`) });
  }
  return out;
}

/** Entries of the symbols of the map; symbols of a building the world does not know are left out. */
export function symbolEntries(index: SymbolIndex, known: (buildingId: string) => boolean): SearchEntry[] {
  const out: SearchEntry[] = [];
  const files = index.files.map(([path, bid]) => ({ path, bid, ok: known(bid), npath: norm(path) }));
  for (const [name, kind, fi, line] of index.symbols) {
    const f = files[fi];
    if (!f?.ok) continue;
    out.push({ type: kind, id: `${f.bid}:${line}:${name}`, label: name, sub: `${f.path}:${line}`, text: `${norm(name)} ${f.npath}`, bid: f.bid, line });
  }
  return out;
}

/** Entries of the use cases ("Procesy"). */
export function useCaseEntries(list: UseCase[]): SearchEntry[] {
  return list.map((u) => ({
    type: 'usecase' as const, id: u.id, label: u.name, sub: `${KIND_LABEL[u.kind] ?? u.kind} · ${u.entry.path}`,
    text: norm(`${u.name} ${u.entry.function} ${u.entry.path} proces`),
  }));
}

const BOUND = new Set(['/', ' ', '_', '.', '-', ':']);

function scoreOne(entry: SearchEntry, tokens: string[]): number {
  let score = 0;
  if (entry.key === undefined) {
    entry.key = norm(entry.label);
    const dot = entry.key.lastIndexOf('.');
    // a qualified symbol is also its last part; a file name keeps its extension
    entry.tail = dot > 0 && entry.type !== 'building' ? entry.key.slice(dot + 1) : entry.key;
  }
  const label = entry.key, tail = entry.tail!;
  for (const t of tokens) {
    const inLabel = label.indexOf(t);
    const inText = inLabel < 0 ? entry.text.indexOf(t) : -1;
    if (inLabel < 0 && inText < 0) return 0;
    if (label === t) score += 100;
    else if (tail === t) score += 90;
    // `StackPack.detect` for "stackpack": a member of the exact name
    else if (inLabel === 0 && label[t.length] === '.') score += 70;
    else if (inLabel === 0 || tail.startsWith(t)) score += 60;
    else if (inLabel > 0) score += BOUND.has(label[inLabel - 1]) ? 45 : 35;
    else {
      // reward matches right after a path separator
      const prev = entry.text[inText - 1];
      score += prev === undefined || BOUND.has(prev) ? 20 : 10;
    }
  }
  return score + TYPE_RANK[entry.type] - Math.min(entry.text.length, 80) / 100;
}

/** The best `limit` hits over one or more indexes, best first (ties by name). */
export function searchIn(indexes: readonly SearchEntry[][], query: string, limit = 15): SearchHit[] {
  const tokens = norm(query).split(/\s+/).filter(Boolean);
  if (!tokens.length) return [];
  const hits: SearchHit[] = [];
  for (const index of indexes) {
    for (const e of index) {
      const s = scoreOne(e, tokens);
      if (s > 0) hits.push({ ...e, score: s });
    }
  }
  hits.sort((a, b) => b.score - a.score || a.label.localeCompare(b.label) || a.sub.localeCompare(b.sub));
  // one declaration once: a class that is also an abstraction is listed as the better-scored of the two
  const seen = new Set<string>(), out: SearchHit[] = [];
  for (const hit of hits) {
    if (out.length >= limit) break;
    const k = hit.bid && hit.line ? `${hit.bid}|${hit.line}|${hit.key}` : '';
    if (k && seen.has(k)) continue;
    if (k) seen.add(k);
    out.push(hit);
  }
  return out;
}

export function search(index: SearchEntry[], query: string, limit = 12): SearchHit[] { return searchIn([index], query, limit); }

const SEL_OF: Partial<Record<HitType, SelType>> = { building: 'b', area: 'a', gate: 'g', endpoint: 'ep', shape: 'sh', resource: 'rs' };

/** What picking a hit does: select something on the map (and fly there), optionally at a line of a building's code,
 *  or open a use case. */
export type PickIntent = { sel: Sel; line?: number; name?: string } | { usecase: string };

export function pickIntent(hit: SearchEntry): PickIntent | null {
  if (hit.type === 'usecase') return { usecase: hit.id };
  const t = SEL_OF[hit.type];
  if (t) return { sel: { t, id: hit.id } };
  if (!hit.bid) return null;
  return hit.line ? { sel: { t: 'b', id: hit.bid }, line: hit.line, name: hit.label } : { sel: { t: 'b', id: hit.bid } };
}

const SYMBOL_KINDS = new Set<string>(['class', 'interface', 'function', 'method']);

/** Check an answer of `GET .../symbols`: malformed rows are dropped. */
export function normalizeSymbols(v: unknown): SymbolIndex {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const files = (Array.isArray(o.files) ? o.files : [])
    .map((f): [string, string] => (Array.isArray(f) && typeof f[0] === 'string' && typeof f[1] === 'string' ? [f[0], f[1]] : ['', '']));
  const symbols = (Array.isArray(o.symbols) ? o.symbols : []).filter((s): s is [string, SymbolKind, number, number] =>
    Array.isArray(s) && typeof s[0] === 'string' && !!s[0] && SYMBOL_KINDS.has(s[1]) && Number.isInteger(s[2]) && s[2] >= 0 && s[2] < files.length
    && !!files[s[2]][1] && Number.isInteger(s[3]) && s[3] > 0);
  return { sha: typeof o.sha === 'string' ? o.sha : '', files, symbols, truncated: o.truncated === true };
}
