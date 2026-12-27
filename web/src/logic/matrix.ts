// Dependency matrix of one city, pure: rows and columns are its top-level areas, an expanded area is replaced by its
// sub-areas (and its own loose files). Cell [r][c] = imports from row r to column c. Rows are ordered so that most
// imports fall below the diagonal (dependencies first, a greedy feedback-arc heuristic); cells above it run against
// the current and a pair of cells on both sides of the diagonal is a cycle.
import type { Area, Flow, Road } from '../types';
import type { AreaTree } from './areas';
import { flowTone } from './flows';
import type { RuleState } from './plan';

export type CellMark = 'forbidden' | 'allowed' | 'bad' | 'warn' | null;
export interface MatrixHeader {
  id: string; name: string; path: string; depth: number;
  /** the area this group was expanded from (sub-areas and own files), null for a top-level area */
  parentId: string | null;
  /** an area with sub-areas: a click expands it */
  expandable: boolean;
  /** the pseudo group of an expanded area's own files */
  own: boolean;
  buildings: number;
}
export interface MatrixCell { count: number; flow: Flow | null; mark: CellMark }
export interface Matrix {
  headers: MatrixHeader[];
  cells: MatrixCell[][];
  total: number;
  /** imports above the diagonal (against the order) */
  above: number;
  max: number;
}

/** The groups of a city for a set of expanded areas, before ordering. */
export function matrixGroups(tree: AreaTree, cityId: string, expanded: Set<string>): MatrixHeader[] {
  const out: MatrixHeader[] = [];
  const add = (a: Area, parentId: string | null) => {
    const kids = tree.children(a.id);
    if (expanded.has(a.id) && kids.length) {
      for (const k of kids) add(k, a.id);
      const own = tree.directBuildings(a.id).length;
      if (own) out.push({ id: 'own:' + a.id, name: `${a.name} (pliki)`, path: a.path, depth: a.depth + 1, parentId: a.id, expandable: false, own: true, buildings: own });
    } else out.push({ id: a.id, name: a.name, path: a.path, depth: a.depth, parentId, expandable: kids.length > 0, own: false, buildings: a.buildings });
  };
  for (const a of tree.districts(cityId)) add(a, null);
  return out;
}

/** Group id of an area under the expansion (null outside the city). */
export function groupOf(tree: AreaTree, groups: Set<string>, areaId: string | undefined): string | null {
  const chain = tree.chain(areaId);
  for (let i = 0; i < chain.length; i++) {
    if (groups.has(chain[i].id)) return chain[i].id;
    // a file directly in an expanded area belongs to that area's own group
    if (i === chain.length - 1 && groups.has('own:' + chain[i].id)) return 'own:' + chain[i].id;
  }
  return null;
}

/**
 * Order nodes so that most of the weight w(u → v) has u after v (row below column). Eades' greedy heuristic for the
 * feedback arc set, reversed: sinks of the import graph (imported, importing nothing) come first.
 */
export function orderRows(ids: string[], weight: (u: string, v: string) => number): string[] {
  const left = new Set(ids);
  const s1: string[] = [], s2: string[] = [];
  const out = (u: string) => { let s = 0; for (const v of left) if (v !== u) s += weight(u, v); return s; };
  const inn = (u: string) => { let s = 0; for (const v of left) if (v !== u) s += weight(v, u); return s; };
  const byId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  while (left.size) {
    let moved = true;
    while (moved) {
      moved = false;
      for (const u of [...left].sort(byId)) if (out(u) === 0) { s2.unshift(u); left.delete(u); moved = true; }
      for (const u of [...left].sort(byId)) if (inn(u) === 0) { s1.push(u); left.delete(u); moved = true; }
    }
    if (!left.size) break;
    const best = [...left].sort((a, b) => out(b) - inn(b) - (out(a) - inn(a)) || byId(a, b))[0];
    s1.push(best);
    left.delete(best);
  }
  // s1 + s2 runs most weight forward (u before v); the matrix wants it backward
  return [...s1, ...s2].reverse();
}

function markOf(f: Flow | null, rule: RuleState | undefined): CellMark {
  if (!f) return null;
  if (rule === 'forbidden') return 'forbidden';
  if (rule === 'allowed' && f.flags.length) return 'allowed';
  const t = flowTone(f.flags);
  return t === 'bad' ? 'bad' : t === 'warn' ? 'warn' : null;
}

export function buildMatrix(input: {
  tree: AreaTree; cityId: string; expanded: Set<string>; roads: Road[]; flows: Flow[];
  areaOf: (bid: string) => string | undefined; cityOf: (bid: string) => string | undefined; rules?: Map<string, RuleState>;
}): Matrix {
  const { tree, cityId } = input;
  const groups = matrixGroups(tree, cityId, input.expanded);
  const ids = new Set(groups.map((g) => g.id));
  const count = new Map<string, number>();
  const key = (a: string, b: string) => a + '\u0000' + b;
  for (const r of input.roads) {
    if (input.cityOf(r.from) !== cityId || input.cityOf(r.to) !== cityId) continue;
    const a = groupOf(tree, ids, input.areaOf(r.from)), b = groupOf(tree, ids, input.areaOf(r.to));
    if (!a || !b || a === b) continue;
    count.set(key(a, b), (count.get(key(a, b)) ?? 0) + 1);
  }
  const flowOf = new Map<string, Flow>();
  for (const f of input.flows) if (f.fromAreaId && f.toAreaId && ids.has(f.fromAreaId) && ids.has(f.toAreaId)) flowOf.set(key(f.fromAreaId, f.toAreaId), f);
  const w = (u: string, v: string) => count.get(key(u, v)) ?? flowOf.get(key(u, v))?.imports ?? 0;
  const order = orderRows(groups.map((g) => g.id), w);
  const byId = new Map(groups.map((g) => [g.id, g]));
  const headers = order.map((id) => byId.get(id)!);
  let total = 0, above = 0, max = 0;
  const cells = headers.map((row, i) => headers.map((col, j) => {
    if (i === j) return { count: 0, flow: null, mark: null };
    const f = flowOf.get(key(row.id, col.id)) ?? null;
    const n = w(row.id, col.id);
    total += n;
    if (j > i) above += n;
    max = Math.max(max, n);
    return { count: n, flow: f, mark: markOf(f, f ? input.rules?.get(f.id) : undefined) };
  }));
  return { headers, cells, total, above, max };
}
