// Fixture geography (the server's role in fixture mode): directories to nested areas and a dense nested packing.
// Rules as in docs/contract.md: a directory forms an area when its subtree holds two or more buildings, chains of
// single-child directories collapse into one area named by the joined path, a lone file sits in its parent's area.
import type { Area, Rect } from '../types';

export const LOT = 7;
const PAD = 2.4;
const GAP = 2.8;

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

/** Something placed in a row of a container: a sub-area, or a strip of lots (one row of buildings). */
export type Placed = { kind: 'area'; id: string; rect: Rect } | { kind: 'lots'; files: string[]; rect: Rect };
/** A row of a container: all items start at `top`; `bottom` is the bottom of the deepest one. */
export interface Row { top: number; bottom: number; items: Placed[] }
/** A city or an area with the rows of things inside it (the fixture plans its lanes from these). */
export interface Container { id: string; rect: Rect; pad: number; rows: Row[] }

interface Box { w: number; d: number; place(x: number, z: number): Placed }

/** Shelf packing: items left to right into rows no wider than `targetW`. */
function shelfRows(items: Box[], targetW: number, gap: number): Box[][] {
  const rows: Box[][] = [];
  let row: Box[] = [], rw = 0;
  for (const it of items) {
    if (row.length && rw + gap + it.w > targetW) { rows.push(row); row = []; rw = 0; }
    rw += (row.length ? gap : 0) + it.w;
    row.push(it);
  }
  if (row.length) rows.push(row);
  return rows;
}

/** Rows stacked top to bottom, each centred; `place` records the placed rows. */
function stack(rows: Box[][], gap: number): { w: number; d: number; place(x: number, z: number, out: Row[]): void } {
  const rowW = rows.map((r) => r.reduce((s, b, i) => s + b.w + (i ? gap : 0), 0));
  const rowD = rows.map((r) => Math.max(...r.map((b) => b.d)));
  const w = Math.max(0, ...rowW), d = rowD.reduce((s, x, i) => s + x + (i ? gap : 0), 0);
  return {
    w, d, place(x, z, out) {
      let cz = z;
      rows.forEach((r, i) => {
        let cx = x + (w - rowW[i]) / 2;
        const items: Placed[] = [];
        for (const b of r) { items.push(b.place(cx, cz)); cx += b.w + gap; }
        out.push({ top: cz, bottom: cz + rowD[i], items });
        cz += rowD[i] + gap;
      });
    },
  };
}

export interface LayoutInput { areas: AreaDraft[] }
export interface LayoutOutput { rects: Map<string, Rect>; lots: Map<string, { x: number; z: number }>; city: Rect; containers: Container[] }

/** Free ground between the top-level areas of a city (avenues run there) and its margin inside the wall. */
export const CITY_GAP = 7;
export const CITY_MARGIN = 7;

/**
 * Pack the areas of a city: each area holds strips of lots for its own buildings and its sub-areas, in rows with
 * lanes between them. Central districts form the middle row of the city. `origin` is the city's minimum corner.
 */
export function layoutCity(input: LayoutInput, origin: [number, number], margin = CITY_MARGIN): LayoutOutput {
  const rects = new Map<string, Rect>();
  const lots = new Map<string, { x: number; z: number }>();
  const containers: Container[] = [];
  const kids = new Map<string | null, AreaDraft[]>();
  for (const a of input.areas) kids.set(a.parentId, [...(kids.get(a.parentId) ?? []), a]);
  const boxOf = (a: AreaDraft): Box => {
    const items: Box[] = [];
    const files = a.files;
    if (files.length) {
      const cols = Math.max(1, Math.ceil(Math.sqrt(files.length * 1.2)));
      for (let i = 0; i < files.length; i += cols) {
        const strip = files.slice(i, i + cols);
        items.push({ w: strip.length * LOT, d: LOT, place: (x, z) => {
          strip.forEach((f, k) => lots.set(f, { x: x + k * LOT, z }));
          return { kind: 'lots', files: strip, rect: { x, z, w: strip.length * LOT, d: LOT } };
        } });
      }
    }
    for (const k of kids.get(a.id) ?? []) items.push(boxOf(k));
    items.sort((p, q) => q.w * q.d - p.w * p.d);
    const area = items.reduce((s, b) => s + b.w * b.d, 0);
    const inner = stack(shelfRows(items, Math.max(...items.map((b) => b.w), Math.sqrt(area) * 1.3), GAP), GAP);
    const w = inner.w + PAD * 2, d = inner.d + PAD * 2;
    return { w, d, place: (x, z) => {
      const rect = { x, z, w, d };
      rects.set(a.id, rect);
      const c: Container = { id: a.id, rect, pad: PAD, rows: [] };
      containers.push(c);
      inner.place(x + PAD, z + PAD, c.rows);
      return { kind: 'area', id: a.id, rect };
    } };
  };
  const tops = kids.get(null) ?? [];
  const boxes = new Map(tops.map((a) => [a.id, boxOf(a)]));
  const size = (a: AreaDraft) => boxes.get(a.id)!.w * boxes.get(a.id)!.d;
  const total = tops.reduce((s, a) => s + size(a), 0);
  const target = Math.max(...tops.map((a) => boxes.get(a.id)!.w), Math.sqrt(total) * 1.35);
  const central = tops.filter((a) => a.central), rest = tops.filter((a) => !a.central).sort((p, q) => size(q) - size(p));
  let rows: Box[][];
  if (!central.length) rows = shelfRows(tops.map((a) => boxes.get(a.id)!), target, CITY_GAP);
  else {
    // the central quarter is the middle row; the other districts are balanced by area above and below it
    const sides: AreaDraft[][] = [[], []], load = [0, 0];
    for (const a of rest) { const i = load[0] <= load[1] ? 0 : 1; sides[i].push(a); load[i] += size(a); }
    const mid = central.map((a) => boxes.get(a.id)!);
    const t = Math.max(target, ...mid.map((b) => b.w));
    rows = [...shelfRows(sides[0].map((a) => boxes.get(a.id)!), t, CITY_GAP), ...shelfRows(mid, t, CITY_GAP), ...shelfRows(sides[1].map((a) => boxes.get(a.id)!), t, CITY_GAP)];
  }
  const all = stack(rows, CITY_GAP);
  const city = { x: origin[0], z: origin[1], w: all.w + margin * 2, d: all.d + margin * 2 };
  const c: Container = { id: 'city', rect: city, pad: margin, rows: [] };
  all.place(origin[0] + margin, origin[1] + margin, c.rows);
  containers.push(c);
  return { rects, lots, city, containers };
}
