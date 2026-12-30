// Fixture geography (the server's role in fixture mode): directories to nested areas, an airy nested packing inside
// every area, and a graph layout of the top-level areas of an island weighted by the flows between them, followed by
// overlap removal that keeps the contract's minimum distances (docs/contract.md, "Areas and spacing").
// Rules as in the contract: a directory forms an area when its subtree holds two or more buildings, chains of
// single-child directories collapse into one area named by the joined path, a lone file sits in its parent's area.
import type { Area, Rect } from '../types';
import { rectGap } from '../logic/coast';

/** Lot pitch: the biggest footprint (5.5) plus the clear distance between neighbouring buildings (2.5). */
export const LOT = 8;
/** Clear distances of the contract (tuned by eye, never below these). */
export const SPACING = { building: 2.5, border: 3, sibling: 7, top: 14, coast: 12, river: 30 };
/** From an area's border to its first lots; the area's own lane runs in the middle of it. */
export const PAD = 4;
/** Between rows and items inside an area (a lane with verges). */
const GAP = SPACING.sibling;

interface Dir { name: string; path: string; files: string[]; kids: Map<string, Dir> }
export interface AreaDraft extends Omit<Area, 'rect' | 'buildings' | 'moved' | 'boundary'> { files: string[] }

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
/** An area with the rows of things inside it (the fixture plans its lanes from these). With `graph` its sub-areas stand
 * freely, like a graph, and curved roads are planned between them. */
export interface Container { id: string; rect: Rect; pad: number; rows: Row[]; graph?: boolean }

/** Sub-areas placed like a graph (the server's `graph_place`; here by hand): the corner of each inside the parent's
 * content. The cart and the checkout, which import each other, stand next to one another with the cart in the middle;
 * the others, tied to neither, stand round them, and the roads between the entrances bend round what is in the way. */
const GRAPH: Record<string, Record<string, [number, number]>> = {
  'web/src/features': { catalog: [0, 0], cart: [64, 25], orders: [105, 6], checkout: [64, 67], account: [12, 71] },
};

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

export interface LayoutInput {
  areas: AreaDraft[];
  /** traffic between top-level areas (imports both ways): the graph layout pulls these together */
  links: { a: string; b: string; weight: number }[];
  /** a sideways pull per top-level area (x direction, -1..1): handlers lean to the river, callers to theirs */
  lean?: Map<string, number>;
  /** manual positions (minimum corners) of areas moved by hand */
  moves?: Map<string, { x: number; z: number }>;
}
export interface LayoutOutput {
  rects: Map<string, Rect>; lots: Map<string, { x: number; z: number }>;
  /** bounding box of the built-up ground */
  city: Rect; containers: Container[];
}

/** Content box of an area: strips of lots for its own buildings and its sub-areas, in rows with lanes between them. */
function areaBoxes(areas: AreaDraft[], rects: Map<string, Rect>, lots: Map<string, { x: number; z: number }>, containers: Container[]) {
  const kids = new Map<string | null, AreaDraft[]>();
  for (const a of areas) kids.set(a.parentId, [...(kids.get(a.parentId) ?? []), a]);
  const boxOf = (a: AreaDraft): Box => {
    const items: Box[] = [];
    const files = a.files;
    if (files.length) {
      const cols = Math.max(1, Math.ceil(Math.sqrt(files.length * 1.6)));
      for (let i = 0; i < files.length; i += cols) {
        const strip = files.slice(i, i + cols);
        items.push({ w: strip.length * LOT, d: LOT, place: (x, z) => {
          strip.forEach((f, k) => lots.set(f, { x: x + k * LOT, z }));
          return { kind: 'lots', files: strip, rect: { x, z, w: strip.length * LOT, d: LOT } };
        } });
      }
    }
    for (const k of kids.get(a.id) ?? []) items.push(boxOf(k));
    const at = GRAPH[a.path], sub = kids.get(a.id) ?? [];
    if (at && !files.length && sub.every((k) => at[k.name])) {
      const w = Math.max(...items.map((b, i) => at[sub[i].name][0] + b.w)) + PAD * 2, d = Math.max(...items.map((b, i) => at[sub[i].name][1] + b.d)) + PAD * 2;
      return { w, d, place: (x, z) => {
        const rect = { x, z, w, d }, c: Container = { id: a.id, rect, pad: PAD, rows: [], graph: true };
        rects.set(a.id, rect);
        containers.push(c);
        const placed = items.map((b, i) => b.place(x + PAD + at[sub[i].name][0], z + PAD + at[sub[i].name][1]));
        c.rows.push({ top: z + PAD, bottom: z + d - PAD, items: placed });
        return { kind: 'area', id: a.id, rect };
      } };
    }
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
  return { kids, boxOf };
}

/** Centre positions of the top-level areas: a deterministic force layout around the central quarter. */
export function forceLayout(tops: { id: string; w: number; d: number; central: boolean }[], links: LayoutInput['links'], lean: Map<string, number> = new Map(), gap = SPACING.top): Map<string, { x: number; z: number }> {
  const n = tops.length;
  const pos = tops.map((t, i) => {
    if (t.central) return { x: (i % 2 ? 1 : -1) * 4, z: 0 };
    const k = tops.filter((x) => !x.central).indexOf(t), m = Math.max(1, tops.filter((x) => !x.central).length);
    const ang = (k / m) * Math.PI * 2 + 0.6;
    const r = 30 + Math.sqrt(tops.reduce((s, x) => s + x.w * x.d, 0)) * 0.45;
    return { x: Math.cos(ang) * r * 1.2, z: Math.sin(ang) * r };
  });
  const index = new Map(tops.map((t, i) => [t.id, i]));
  const sep = () => {
    // overlap removal: rectangles grown by half the gap must not overlap; push along the axis of least overlap
    let moved = false;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const a = tops[i], b = tops[j], p = pos[i], q = pos[j];
      const ox = (a.w + b.w) / 2 + gap - Math.abs(p.x - q.x), oz = (a.d + b.d) / 2 + gap - Math.abs(p.z - q.z);
      if (ox <= 0 || oz <= 0) continue;
      moved = true;
      const wi = a.central ? 0.25 : 1, wj = b.central ? 0.25 : 1, f = 1 / (wi + wj);
      if (ox < oz) { const s = p.x <= q.x ? -1 : 1; p.x += s * ox * wi * f + s * 0.01; q.x -= s * ox * wj * f + s * 0.01; }
      else { const s = p.z <= q.z ? -1 : 1; p.z += s * oz * wi * f + s * 0.01; q.z -= s * oz * wj * f + s * 0.01; }
    }
    return moved;
  };
  for (let it = 0; it < 260; it++) {
    const cool = 1 - it / 260;
    // links pull areas that exchange a lot towards each other
    for (const l of links) {
      const i = index.get(l.a), j = index.get(l.b);
      if (i === undefined || j === undefined) continue;
      const p = pos[i], q = pos[j], dx = q.x - p.x, dz = q.z - p.z;
      const f = Math.min(0.08, 0.012 * Math.log2(1 + l.weight)) * cool;
      p.x += dx * f; p.z += dz * f; q.x -= dx * f; q.z -= dz * f;
    }
    // gravity to the middle (strong for the central quarter) and the sideways lean
    tops.forEach((t, i) => {
      const g = (t.central ? 0.06 : 0.012) * cool;
      pos[i].x -= pos[i].x * g; pos[i].z -= pos[i].z * g;
      pos[i].x += (lean.get(t.id) ?? 0) * 1.4 * cool;
    });
    sep();
  }
  for (let k = 0; k < 400 && sep(); k++) { /* until every pair keeps the gap */ }
  return new Map(tops.map((t, i) => [t.id, { x: Math.round(pos[i].x * 2) / 2, z: Math.round(pos[i].z * 2) / 2 }]));
}

/**
 * Lay out one island's areas: the nested packing of every area, the top-level areas placed by the force layout
 * (moved areas at their manual corners, translated with their subtree), at `origin` = the island's centre.
 */
export function layoutCity(input: LayoutInput, origin: [number, number]): LayoutOutput {
  const rects = new Map<string, Rect>();
  const lots = new Map<string, { x: number; z: number }>();
  const containers: Container[] = [];
  const { kids, boxOf } = areaBoxes(input.areas, rects, lots, containers);
  const tops = kids.get(null) ?? [];
  const boxes = new Map(tops.map((a) => [a.id, boxOf(a)]));
  const centres = forceLayout(tops.map((a) => ({ id: a.id, w: boxes.get(a.id)!.w, d: boxes.get(a.id)!.d, central: a.central })), input.links, input.lean);
  for (const a of tops) {
    const b = boxes.get(a.id)!, c = centres.get(a.id)!;
    b.place(Math.round((origin[0] + c.x - b.w / 2) * 2) / 2, Math.round((origin[1] + c.z - b.d / 2) * 2) / 2);
  }
  for (const [id, to] of input.moves ?? []) moveSubtree(id, to, input.areas, rects, lots, containers);
  const all = tops.map((a) => rects.get(a.id)!);
  const x0 = Math.min(...all.map((r) => r.x)), z0 = Math.min(...all.map((r) => r.z));
  const x1 = Math.max(...all.map((r) => r.x + r.w)), z1 = Math.max(...all.map((r) => r.z + r.d));
  return { rects, lots, city: { x: x0, z: z0, w: x1 - x0, d: z1 - z0 }, containers };
}

/** Translate an area with its sub-areas and lots to a new minimum corner; a nested one leaves its parent's row. */
function moveSubtree(id: string, to: { x: number; z: number }, areas: AreaDraft[], rects: Map<string, Rect>, lots: Map<string, { x: number; z: number }>, containers: Container[]): void {
  const r = rects.get(id);
  if (!r) return;
  const dx = to.x - r.x, dz = to.z - r.z;
  if (!dx && !dz) return;
  const sub = new Set([id]);
  for (let grew = true; grew;) { grew = false; for (const a of areas) if (a.parentId && sub.has(a.parentId) && !sub.has(a.id)) { sub.add(a.id); grew = true; } }
  const shift = (q: Rect) => { q.x += dx; q.z += dz; };
  for (const a of sub) { const q = rects.get(a); if (q) shift(q); }
  for (const a of areas) if (sub.has(a.id)) for (const f of a.files) { const l = lots.get(f); if (l) { l.x += dx; l.z += dz; } }
  for (const c of containers) {
    if (sub.has(c.id)) {
      for (const row of c.rows) { row.top += dz; row.bottom += dz; for (const it of row.items) if (it.kind === 'lots') shift(it.rect); }
      continue;
    }
    // the parent: its rows are formed again from where the items stand now
    const item = c.rows.flatMap((row) => row.items).find((it) => it.kind === 'area' && it.id === id);
    if (item) { item.rect = rects.get(id)!; if (!c.graph) c.rows = regroupRows(c.rows.flatMap((row) => row.items)); }
  }
}

/** Rows from free-standing items: sorted by their top, a new row starts below the deepest item of the current one. */
export function regroupRows(items: Placed[]): Row[] {
  const list = [...items].sort((a, b) => a.rect.z - b.rect.z || a.rect.x - b.rect.x);
  const rows: Row[] = [];
  for (const it of list) {
    const cur = rows[rows.length - 1];
    if (cur && it.rect.z < cur.bottom) { cur.items.push(it); cur.bottom = Math.max(cur.bottom, it.rect.z + it.rect.d); cur.top = Math.min(cur.top, it.rect.z); }
    else rows.push({ top: it.rect.z, bottom: it.rect.z + it.rect.d, items: [it] });
  }
  for (const r of rows) r.items.sort((a, b) => a.rect.x - b.rect.x);
  return rows;
}

/** Smallest clear distance between top-level rectangles of one island (for tests). */
export function minTopGap(rs: Rect[]): number {
  let best = Infinity;
  for (let i = 0; i < rs.length; i++) for (let j = i + 1; j < rs.length; j++) best = Math.min(best, rectGap(rs[i], rs[j]));
  return best;
}
