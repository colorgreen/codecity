// Dependencies of a selected building or estate, in two groups the owner switches on and off in the top bar:
// "Zależy od" (what it imports) and "Używają go" (who imports it). The streets of `GET .../streets` carry both
// directions; the group of a street is read from its import roads (`Road.from` / `Road.to`), so it does not depend on
// the server marking the direction. A fourth group, "Implementuje / Implementacje" (interfaces and their
// implementations, World.abstractions), is drawn by scene/abstractions.ts and listed only where there are some. Pure.
import type { Road, Street } from '../types';
import { dedupePts, type XZ } from './polyline';

/** out: the selection depends on it, in: it uses the selection, internal: both ends inside the selected estate,
 *  impl: implements / is implemented. */
export type DepGroup = 'out' | 'in' | 'internal' | 'impl';
/** internal: both ends inside the selected estate (its own group, off by default, counted in neither of the others) */
export type StreetDir = 'out' | 'in' | 'internal';

export interface DepGroupInfo { id: DepGroup; label: string; hint: string; hidden: boolean }

export const DEP_GROUPS: DepGroupInfo[] = [
  { id: 'out', label: 'Zależy od', hint: 'pliki, które importuje: pełne pasmo, strzałki od niego', hidden: false },
  { id: 'in', label: 'Używają go', hint: 'pliki, które go importują: pasmo przerywane, strzałki do niego', hidden: false },
  // estates only: imports with both ends inside the estate (thin grey lines, no arrowheads)
  { id: 'internal', label: 'Wewnątrz osiedla', hint: 'importy między plikami tego osiedla: cienka szara linia', hidden: false },
  // interfaces and their implementations (logic/abstractions.ts): listed only where there are some
  { id: 'impl', label: 'Implementuje / Implementacje', hint: 'interfejsy i ich implementacje: wzdłuż dróg od implementacji do abstrakcji, pusty grot; po wybraniu budynku', hidden: false },
];

export type DepShow = Record<DepGroup, boolean>;
export const DEP_SHOW_DEFAULT: DepShow = { out: true, in: true, internal: false, impl: true };
const DEP_SHOW_KEY = 'codecity:dep-show';
/** The switches as the owner left them (the default for a missing or broken value). */
export function readDepShow(store: Pick<Storage, 'getItem'> | null): DepShow {
  try {
    const v = JSON.parse(store?.getItem(DEP_SHOW_KEY) ?? '{}') as Partial<Record<string, unknown>>, out = { ...DEP_SHOW_DEFAULT };
    for (const g of Object.keys(out) as DepGroup[]) if (typeof v?.[g] === 'boolean') out[g] = v[g] as boolean;
    return out;
  } catch { return { ...DEP_SHOW_DEFAULT }; }
}
export function writeDepShow(store: Pick<Storage, 'setItem'> | null, v: DepShow): void {
  try { store?.setItem(DEP_SHOW_KEY, JSON.stringify(v)); } catch { /* private mode */ }
}
/** Head of an arrow on a band `width` wide: a little wider than the band, so it stays on the street. */
export function headSize(width: number, scale: number): { len: number; half: number } {
  const half = Math.min(1.1 * scale, Math.max(0.3 * scale, width * 0.95));
  return { len: half * 2.1, half };
}

/** The context whose dependencies are shown: a building or an estate (its whole subtree). */
export type DepContext = { t: 'b'; id: string } | { t: 'a'; id: string; inside: Set<string> };

/**
 * Which way a street runs for the context: `out` when its imports leave the selection, `in` when they reach it.
 * Taken from the roads first (they always say who imports whom), then from the street's own ends.
 */
export function streetDir(ctx: DepContext, s: Pick<Street, 'roadIds' | 'fromBuildingId' | 'toBuildingId' | 'fromAreaId' | 'toAreaId'>,
  road: (id: string) => Pick<Road, 'from' | 'to'> | undefined, areaOf: (bid: string) => string | undefined): StreetDir {
  const mine = (bid: string | null | undefined): boolean => {
    if (!bid) return false;
    if (ctx.t === 'b') return bid === ctx.id;
    return ctx.inside.has(areaOf(bid) ?? '');
  };
  for (const rid of s.roadIds) {
    const r = road(rid);
    if (!r) continue;
    const f = mine(r.from), t = mine(r.to);
    if (f && t) return 'internal';
    if (f) return 'out';
    if (t) return 'in';
  }
  if (ctx.t === 'b') {
    if (s.fromBuildingId === ctx.id) return 'out';
    if (s.toBuildingId === ctx.id) return 'in';
    return 'out';
  }
  const fi = ctx.inside.has(s.fromAreaId ?? ''), ti = ctx.inside.has(s.toAreaId ?? '');
  if (fi && ti) return 'internal';
  return ti && !fi ? 'in' : 'out';
}

export interface DepSummary {
  /** distinct buildings on the other end */
  buildings: string[];
  /** import roads */
  imports: number;
  /** streets drawn for the group */
  streets: number;
}

/**
 * The two groups of a context from its streets: per group the buildings on the other end (most imports first) and
 * the number of imports. Imports inside the selected estate belong to neither.
 */
export function depGroups(ctx: DepContext, streets: Pick<Street, 'roadIds' | 'fromBuildingId' | 'toBuildingId' | 'fromAreaId' | 'toAreaId'>[],
  road: (id: string) => Pick<Road, 'from' | 'to'> | undefined, areaOf: (bid: string) => string | undefined): Record<'out' | 'in' | 'internal', DepSummary> {
  const acc = { out: new Map<string, number>(), in: new Map<string, number>() };
  const n = { out: { imports: 0, streets: 0 }, in: { imports: 0, streets: 0 } };
  const inner = { files: new Set<string>(), imports: 0, streets: 0 };
  for (const s of streets) {
    const d = streetDir(ctx, s, road, areaOf);
    if (d === 'internal') {
      inner.streets++;
      for (const rid of s.roadIds) { const r = road(rid); if (r) { inner.imports++; inner.files.add(r.from); inner.files.add(r.to); } }
      continue;
    }
    n[d].streets++;
    for (const rid of s.roadIds) {
      const r = road(rid);
      if (!r) continue;
      const other = d === 'out' ? r.to : r.from;
      // a road of an estate's street may run inside the estate too: it counts as internal, not here
      if (ctx.t === 'a' && ctx.inside.has(areaOf(other) ?? '')) { inner.imports++; inner.files.add(r.from); inner.files.add(r.to); continue; }
      n[d].imports++;
      acc[d].set(other, (acc[d].get(other) ?? 0) + 1);
    }
  }
  const sorted = (m: Map<string, number>) => [...m.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([id]) => id);
  return {
    out: { buildings: sorted(acc.out), imports: n.out.imports, streets: n.out.streets },
    in: { buildings: sorted(acc.in), imports: n.in.imports, streets: n.in.streets },
    internal: { buildings: [...inner.files].sort(), imports: inner.imports, streets: inner.streets },
  };
}

/** Whether a street of this direction is drawn under the owner's switches. */
export function dirShown(d: StreetDir, show: DepShow): boolean {
  return show[d];
}

/**
 * An arrowhead at the end of a line, pointing the way the line runs (from its first point to its last): the tip on
 * the last point, the base `len` back along the last stretch, `half` to each side. Triangles; [] for a line that has
 * no length.
 */
export function arrowHead(line: XZ[], len: number, half: number): XZ[] {
  const p = dedupePts(line);
  if (p.length < 2 || len <= 0) return [];
  const tip = p[p.length - 1];
  // the direction of the last `len` of the line (a curve's end bends: look back far enough to see its heading)
  let back = p[p.length - 2];
  for (let i = p.length - 2; i >= 0; i--) { back = p[i]; if (Math.hypot(tip[0] - back[0], tip[1] - back[1]) >= len) break; }
  const dx = tip[0] - back[0], dz = tip[1] - back[1], l = Math.hypot(dx, dz);
  if (l < 1e-9) return [];
  const ux = dx / l, uz = dz / l, nx = -uz, nz = ux;
  const bx = tip[0] - ux * len, bz = tip[1] - uz * len;
  return [[bx + nx * half, bz + nz * half], [tip[0], tip[1]], [bx - nx * half, bz - nz * half]];
}

/** The heading of an arrowhead (unit vector from its base to its tip), for tests and labels. */
export function arrowDir(tris: XZ[]): XZ | null {
  if (tris.length < 3) return null;
  const [a, tip, c] = tris;
  const bx = (a[0] + c[0]) / 2, bz = (a[1] + c[1]) / 2, dx = tip[0] - bx, dz = tip[1] - bz, l = Math.hypot(dx, dz);
  return l < 1e-9 ? null : [dx / l, dz / l];
}

/**
 * Dashes along a line for the "Używają go" pattern: `dash` drawn, `gap` left out; a line shorter than one period
 * still gets one dash in its middle, so no street vanishes. Returns the sub-lines (the caller makes ribbons).
 */
export function dashRuns(line: XZ[], dash: number, gap: number): XZ[][] {
  const p = dedupePts(line);
  if (p.length < 2 || dash <= 0) return [];
  const cum = [0];
  for (let i = 1; i < p.length; i++) cum.push(cum[i - 1] + Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]));
  const total = cum[cum.length - 1];
  if (total <= 0) return [];
  const cut = (s0: number, s1: number): XZ[] => {
    const at = (s: number): XZ => {
      let i = 1;
      while (i < cum.length - 1 && cum[i] < s) i++;
      const f = (s - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1);
      return [p[i - 1][0] + (p[i][0] - p[i - 1][0]) * f, p[i - 1][1] + (p[i][1] - p[i - 1][1]) * f];
    };
    const out: XZ[] = [at(s0)];
    for (let i = 1; i < p.length - 1; i++) if (cum[i] > s0 && cum[i] < s1) out.push(p[i]);
    out.push(at(s1));
    return out;
  };
  if (total < dash + gap) { const d = Math.min(dash, total * 0.6); return [cut((total - d) / 2, (total + d) / 2)]; }
  const out: XZ[][] = [];
  for (let s = gap / 2; s + dash <= total + 1e-9; s += dash + gap) out.push(cut(s, Math.min(total, s + dash)));
  return out;
}
