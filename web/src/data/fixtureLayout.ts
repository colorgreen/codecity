// Fixture geography (the server's role in fixture mode): directories to nested areas and a dense nested packing.
// Rules as in docs/contract.md: a directory forms an area when its subtree holds two or more buildings, chains of
// single-child directories collapse into one area named by the joined path, a lone file sits in its parent's area.
import type { Area, Rect } from '../types';

export const LOT = 7;
const PAD = 2;
const GAP = 2.5;

interface Dir { name: string; path: string; files: string[]; kids: Map<string, Dir> }
export interface AreaDraft extends Omit<Area, 'rect' | 'buildings'> { files: string[] }

function count(d: Dir): number { let n = d.files.length; for (const k of d.kids.values()) n += count(k); return n; }

/** Areas of one city from the paths of its buildings (relative to `root`). Files map path -> area id. */
export function areasFromPaths(cityId: string, root: string, paths: string[]): { areas: AreaDraft[]; areaOf: Map<string, string> } {
  const top: Dir = { name: root.split('/').pop() || root, path: root, files: [], kids: new Map() };
  for (const p of paths) {
    const rel = p.startsWith(root + '/') ? p.slice(root.length + 1) : p;
    const parts = rel.split('/');
    let d = top;
    for (const seg of parts.slice(0, -1)) {
      let k = d.kids.get(seg);
      if (!k) { k = { name: seg, path: d.path + '/' + seg, files: [], kids: new Map() }; d.kids.set(seg, k); }
      d = k;
    }
    d.files.push(p);
  }
  const areas: AreaDraft[] = [];
  const areaOf = new Map<string, string>();
  const slug = (s: string) => s.replace(/[^a-zA-Z0-9]+/g, '-').toLowerCase();
  let rootArea: AreaDraft | null = null;
  const rootFiles = (): AreaDraft => {
    if (!rootArea) {
      rootArea = { id: `a-${cityId}-root`, cityId, parentId: null, name: top.name, path: top.path, depth: 0, central: false, files: [] };
      areas.push(rootArea);
    }
    return rootArea;
  };
  const place = (d: Dir, depth: number, parent: AreaDraft | null) => {
    let n = d, name = d.name;
    while (n.files.length === 0 && n.kids.size === 1) { n = [...n.kids.values()][0]; name += '/' + n.name; }
    if (count(n) < 2) {
      const host = parent ?? rootFiles();
      const all = (x: Dir): string[] => [...x.files, ...[...x.kids.values()].flatMap(all)];
      host.files.push(...all(n));
      return;
    }
    const a: AreaDraft = { id: `a-${cityId}-${slug(n.path)}`, cityId, parentId: parent?.id ?? null, name, path: n.path, depth, central: false, files: [...n.files] };
    areas.push(a);
    for (const k of [...n.kids.values()].sort((x, y) => x.name.localeCompare(y.name))) place(k, depth + 1, a);
  };
  if (top.files.length) rootFiles().files.push(...top.files);
  for (const k of [...top.kids.values()].sort((x, y) => x.name.localeCompare(y.name))) place(k, 0, null);
  for (const a of areas) for (const f of a.files) areaOf.set(f, a.id);
  return { areas, areaOf };
}

interface Box { w: number; d: number; place(x: number, z: number): void }

function shelf(items: Box[], targetW: number): { w: number; d: number; place(x: number, z: number): void } {
  const rows: Box[][] = [];
  let row: Box[] = [], rw = 0;
  for (const it of items) {
    if (row.length && rw + GAP + it.w > targetW) { rows.push(row); row = []; rw = 0; }
    rw += (row.length ? GAP : 0) + it.w;
    row.push(it);
  }
  if (row.length) rows.push(row);
  const rowW = rows.map((r) => r.reduce((s, b, i) => s + b.w + (i ? GAP : 0), 0));
  const rowD = rows.map((r) => Math.max(...r.map((b) => b.d)));
  const w = Math.max(0, ...rowW), d = rowD.reduce((s, x, i) => s + x + (i ? GAP : 0), 0);
  return {
    w, d, place(x, z) {
      let cz = z;
      rows.forEach((r, i) => {
        let cx = x + (w - rowW[i]) / 2;
        for (const b of r) { b.place(cx, cz); cx += b.w + GAP; }
        cz += rowD[i] + GAP;
      });
    },
  };
}

export interface LayoutInput { areas: AreaDraft[] }
export interface LayoutOutput { rects: Map<string, Rect>; lots: Map<string, { x: number; z: number }>; city: Rect }

/**
 * Pack the areas of a city: each area holds a block of lots for its own buildings and its sub-areas, with lanes
 * between siblings. Central districts go in the middle column of the city. `origin` is the city's minimum corner.
 */
export function layoutCity(input: LayoutInput, origin: [number, number], margin = 6): LayoutOutput {
  const rects = new Map<string, Rect>();
  const lots = new Map<string, { x: number; z: number }>();
  const kids = new Map<string | null, AreaDraft[]>();
  for (const a of input.areas) kids.set(a.parentId, [...(kids.get(a.parentId) ?? []), a]);
  const boxOf = (a: AreaDraft): Box => {
    const items: Box[] = [];
    const files = a.files;
    if (files.length) {
      const cols = Math.max(1, Math.ceil(Math.sqrt(files.length * 1.2)));
      const rows = Math.ceil(files.length / cols);
      items.push({ w: cols * LOT, d: rows * LOT, place: (x, z) => files.forEach((f, i) => lots.set(f, { x: x + (i % cols) * LOT, z: z + Math.floor(i / cols) * LOT })) });
    }
    for (const k of kids.get(a.id) ?? []) items.push(boxOf(k));
    items.sort((p, q) => q.w * q.d - p.w * p.d);
    const area = items.reduce((s, b) => s + b.w * b.d, 0);
    const inner = shelf(items, Math.max(...items.map((b) => b.w), Math.sqrt(area) * 1.3));
    const w = inner.w + PAD * 2, d = inner.d + PAD * 2;
    return { w, d, place: (x, z) => { rects.set(a.id, { x, z, w, d }); inner.place(x + PAD, z + PAD); } };
  };
  const tops = kids.get(null) ?? [];
  const central = tops.filter((a) => a.central), rest = tops.filter((a) => !a.central);
  const boxes = new Map(tops.map((a) => [a.id, boxOf(a)]));
  const area = (a: AreaDraft) => boxes.get(a.id)!.w * boxes.get(a.id)!.d;
  if (!central.length) {
    const total = tops.reduce((s, a) => s + area(a), 0);
    const target = Math.max(...tops.map((a) => boxes.get(a.id)!.w), Math.sqrt(total) * 1.35);
    const one = shelf(tops.map((a) => boxes.get(a.id)!), target);
    one.place(origin[0] + margin, origin[1] + margin);
    return { rects, lots, city: { x: origin[0], z: origin[1], w: one.w + margin * 2, d: one.d + margin * 2 } };
  }
  // central quarter in the middle column, the other districts balanced by area on its two sides
  const sides: AreaDraft[][] = [[], []];
  const load = [0, 0];
  for (const a of [...rest].sort((p, q) => area(q) - area(p))) { const i = load[0] <= load[1] ? 0 : 1; sides[i].push(a); load[i] += area(a); }
  const column = (list: AreaDraft[]) => {
    const bs = list.map((a) => boxes.get(a.id)!);
    return shelf(bs, Math.max(...bs.map((b) => b.w)));
  };
  const cols = [sides[0], central, sides[1]].filter((c) => c.length).map(column);
  const w = cols.reduce((s, c, i) => s + c.w + (i ? GAP * 1.6 : 0), 0), d = Math.max(...cols.map((c) => c.d));
  let x = origin[0] + margin;
  for (const c of cols) { c.place(x, origin[1] + margin + (d - c.d) / 2); x += c.w + GAP * 1.6; }
  return { rects, lots, city: { x: origin[0], z: origin[1], w: w + margin * 2, d: d + margin * 2 } };
}
