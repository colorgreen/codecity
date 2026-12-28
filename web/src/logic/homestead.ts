// Homesteads (docs/contract.md, "Homesteads: a file and its satellites"): one building with annexes on its lot. Pure
// logic, no three.js: defaults for older servers, where each annex's model stands on its plot, the garden's beds, the
// words for the card and which annex a change of a turn belongs to.
import type { Annex, AnnexKind, Building, Change, Rect } from '../types';
import { count } from './plural';

export const ANNEX_KINDS: AnnexKind[] = ['stories', 'tests', 'styles', 'fixtures', 'docs', 'index'];

/** Polish name of each annex's model, what its files are, and how its `count` is said. */
export const ANNEX_INFO: Record<AnnexKind, { name: string; what: string; unit: [string, string, string] | null; legend: string }> = {
  stories: { name: 'ogródek', what: 'historyjki (Storybook)', unit: ['historyjka', 'historyjki', 'historyjek'], legend: 'ogródek: historyjki komponentu, jedna grządka na historyjkę' },
  tests: { name: 'strażnica', what: 'testy', unit: ['test', 'testy', 'testów'], legend: 'strażnica z flagą: testy pliku' },
  styles: { name: 'farbiarnia', what: 'style', unit: null, legend: 'farbiarnia (kadzie z farbą): style' },
  fixtures: { name: 'skrzynie', what: 'dane testowe (fixtures, mocki)', unit: null, legend: 'skrzynie: dane testowe i mocki' },
  docs: { name: 'tablica', what: 'dokumentacja', unit: null, legend: 'tablica ogłoszeń: dokumentacja' },
  index: { name: 'szyld', what: 'plik index (re-eksport)', unit: null, legend: 'szyld przy drzwiach: index, który tylko re-eksportuje' },
};

export const isAnnexKind = (k: unknown): k is AnnexKind => typeof k === 'string' && (ANNEX_KINDS as string[]).includes(k);

/** At most this many garden beds are drawn (one per story). */
export const MAX_BEDS = 8;

type Loose = Record<string, unknown>;
const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function rectOf(v: unknown): Rect | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Loose;
  return fin(r.x) && fin(r.z) && fin(r.w) && fin(r.d) && r.w > 0 && r.d > 0 ? { x: r.x, z: r.z, w: r.w, d: r.d } : null;
}

/** `r` clipped to `to`; null when less than a sliver is left. */
function clip(r: Rect, to: Rect, min = 0.2): Rect | null {
  const x0 = Math.max(r.x, to.x), z0 = Math.max(r.z, to.z), x1 = Math.min(r.x + r.w, to.x + to.w), z1 = Math.min(r.z + r.d, to.z + to.d);
  return x1 - x0 >= min && z1 - z0 >= min ? { x: x0, z: z0, w: x1 - x0, d: z1 - z0 } : null;
}

/**
 * Plots for annexes that came without a usable one (a server mid-change): the ground of the footprint the house leaves
 * free, south of the house first (never on the door side, which is north), else beside it; with no free ground the house
 * gives up its southern third. Plots are split evenly along the strip.
 */
export function fallbackPlots(foot: Rect, house: Rect, n: number): { house: Rect; plots: Rect[] } {
  if (n <= 0) return { house, plots: [] };
  let h = house;
  const south = foot.z + foot.d - (h.z + h.d), east = foot.x + foot.w - (h.x + h.w), west = h.x - foot.x;
  let strip: Rect;
  if (south >= 0.8) strip = { x: foot.x, z: h.z + h.d, w: foot.w, d: south };
  else if (Math.max(east, west) >= 0.8) strip = east >= west ? { x: h.x + h.w, z: foot.z, w: east, d: foot.d } : { x: foot.x, z: foot.z, w: west, d: foot.d };
  else {
    const d = Math.max(0.8, foot.d * 0.35);
    h = { x: house.x, z: house.z, w: house.w, d: Math.max(0.5, foot.z + foot.d - d - house.z) };
    strip = { x: foot.x, z: foot.z + foot.d - d, w: foot.w, d };
  }
  const along = strip.w >= strip.d;
  const plots = Array.from({ length: n }, (_, i) => along
    ? { x: strip.x + (strip.w * i) / n, z: strip.z, w: strip.w / n, d: strip.d }
    : { x: strip.x, z: strip.z + (strip.d * i) / n, w: strip.w, d: strip.d / n });
  return { house: h, plots };
}

/**
 * Make a building's homestead fields conform (in place): `house` is the footprint when absent or broken, `annexes`
 * keep the known kinds with their plots clipped to the footprint (or a fallback plot), `preview` is null without
 * stories, and a `tests` annex means the file has tests.
 */
export function normalizeHomestead<T extends Building>(b: T): T {
  const l = b as unknown as Loose;
  const foot: Rect = { x: b.x, z: b.z, w: b.w, d: b.d };
  let house = rectOf(l.house);
  house = house ? clip(house, foot) : null;
  const raw = Array.isArray(l.annexes) ? (l.annexes as Loose[]) : [];
  const annexes: Annex[] = [];
  const missing: number[] = [];
  for (const a of raw) {
    if (!a || !isAnnexKind(a.kind)) continue;
    const plot = rectOf(a);
    const inside = plot ? clip(plot, foot) : null;
    annexes.push({ kind: a.kind, path: typeof a.path === 'string' ? a.path : '', nloc: fin(a.nloc) ? a.nloc : 0,
      count: fin(a.count) ? Math.max(0, Math.round(a.count)) : null, ...(inside ?? { x: foot.x, z: foot.z, w: 0, d: 0 }) });
    if (!inside) missing.push(annexes.length - 1);
  }
  let h = house ?? foot;
  if (missing.length) {
    const fb = fallbackPlots(foot, h, missing.length);
    h = fb.house;
    missing.forEach((k, i) => Object.assign(annexes[k], fb.plots[i]));
  }
  b.house = h;
  b.annexes = annexes;
  const pv = l.preview as Loose | null | undefined;
  const stories = pv && Array.isArray(pv.stories)
    ? (pv.stories as Loose[]).filter((s) => s && typeof s.id === 'string' && s.id).map((s) => ({ id: s.id as string, name: typeof s.name === 'string' && s.name ? s.name : s.id as string }))
    : [];
  b.preview = stories.length ? { stories } : null;
  if (annexes.some((a) => a.kind === 'tests')) b.hasTests = true;
  return b;
}

/** Where an annex's model stands: the middle of its plot, a turn about Y and the scale of the unit model. */
export interface AnnexPlacement { kind: AnnexKind; x: number; z: number; ry: number; sx: number; sy: number; sz: number }

/**
 * The model of an annex on its plot. Every annex model is built in a unit footprint facing +z. The garden stretches
 * over its whole plot with its long side along local x (beds in rows); the others keep their proportions, scaled by
 * the shorter side of the plot and standing in its middle. The signpost faces the street (north, where the door is),
 * the rest face away from the house so they show their front.
 */
export function annexPlacement(a: Pick<Annex, 'kind' | 'x' | 'z' | 'w' | 'd'>, house: Rect): AnnexPlacement {
  const x = a.x + a.w / 2, z = a.z + a.d / 2;
  const short = Math.min(a.w, a.d), long = Math.max(a.w, a.d);
  if (a.kind === 'stories') {
    const alongX = a.w >= a.d;
    return { kind: a.kind, x, z, ry: alongX ? 0 : Math.PI / 2, sx: long * 0.96, sy: Math.min(short, 2.6), sz: short * 0.96 };
  }
  const s = short * 0.9;
  let ry = 0;
  if (a.kind === 'index') ry = Math.PI;
  else {
    const dx = x - (house.x + house.w / 2), dz = z - (house.z + house.d / 2);
    // front (+z) away from the house: south 0, east +90°, west -90°
    ry = Math.abs(dz) >= Math.abs(dx) ? (dz >= 0 ? 0 : Math.PI) : dx > 0 ? Math.PI / 2 : -Math.PI / 2;
  }
  return { kind: a.kind, x, z, ry, sx: s, sy: s, sz: s };
}

/** Number of beds of a garden: one per story, at most MAX_BEDS; three when the count is not known. */
export const bedCount = (a: Pick<Annex, 'count'>): number => Math.max(1, Math.min(MAX_BEDS, a.count ?? 3));

/**
 * The beds of a garden in world coordinates: rows along the long side of the plot inside its fence, one row for up
 * to four beds on a long plot, else two rows. Every bed lies inside the plot.
 */
export function gardenBeds(a: Pick<Annex, 'count' | 'x' | 'z' | 'w' | 'd'>): Rect[] {
  const n = bedCount(a);
  const alongX = a.w >= a.d;
  const long = alongX ? a.w : a.d, short = alongX ? a.d : a.w;
  const rows = n <= 4 && long / short >= 1.6 ? 1 : n === 1 ? 1 : 2;
  const cols = Math.ceil(n / rows);
  // inside the fence: 12% margin on every side
  const il = long * 0.76, is = short * 0.7;
  const cl = il / cols, cs = is / rows;
  const out: Rect[] = [];
  for (let i = 0; i < n; i++) {
    const r = Math.floor(i / cols), c = i % cols;
    const inRow = r === rows - 1 ? n - cols * (rows - 1) : cols;
    const off = (cols - inRow) / 2;
    const ul = -il / 2 + (c + off + 0.5) * cl, us = -is / 2 + (r + 0.5) * cs;
    const bl = cl * 0.62, bs = cs * 0.72;
    const cx = a.x + a.w / 2 + (alongX ? ul : us), cz = a.z + a.d / 2 + (alongX ? us : ul);
    const bw = alongX ? bl : bs, bd = alongX ? bs : bl;
    out.push({ x: cx - bw / 2, z: cz - bd / 2, w: bw, d: bd });
  }
  return out;
}

/** One annex in words: "ogródek: 6 historyjek", "strażnica: 12 testów", "farbiarnia: style". */
export function annexWords(a: Pick<Annex, 'kind' | 'count'>): string {
  const info = ANNEX_INFO[a.kind];
  if (info.unit && a.count !== null && a.count !== undefined) return `${info.name}: ${count(a.count, ...info.unit)}`;
  return `${info.name}: ${info.what}`;
}

/** The annexes of a homestead in one line, in the contract's order: "ogródek: 6 historyjek · strażnica: 12 testów". */
export function annexSummary(annexes: readonly Pick<Annex, 'kind' | 'count'>[]): string {
  const by = new Map<AnnexKind, { kind: AnnexKind; count: number | null }>();
  for (const a of annexes) {
    const cur = by.get(a.kind);
    // two files of one kind (X.test.ts and X.spec.ts) are one annex in words, their counts summed
    by.set(a.kind, cur ? { kind: a.kind, count: cur.count !== null || a.count !== null ? (cur.count ?? 0) + (a.count ?? 0) : null } : { kind: a.kind, count: a.count });
  }
  return ANNEX_KINDS.filter((k) => by.has(k)).map((k) => annexWords(by.get(k)!)).join(' · ');
}

/**
 * The annex of a building a change of a turn belongs to: the server's `annex` (its first annex of that kind, or the
 * one with the change's path), else an annex whose path is the change's path (a server that leaves `annex` out); null
 * for the main file.
 */
export function annexOfChange(c: Pick<Change, 'path' | 'annex' | 'from'>, b: Pick<Building, 'annexes'> | undefined): Annex | null {
  const list = b?.annexes ?? [];
  if (!list.length) return null;
  if (c.annex) return list.find((a) => a.kind === c.annex && (a.path === c.path || a.path === c.from)) ?? list.find((a) => a.kind === c.annex) ?? null;
  return list.find((a) => a.path && (a.path === c.path || a.path === c.from)) ?? null;
}

/** Search text of a homestead's annexes: their paths and the annex names. */
export function annexSearchText(b: Pick<Building, 'annexes'>): string {
  return (b.annexes ?? []).map((a) => `${a.path} ${ANNEX_INFO[a.kind].name}`).join(' ');
}
