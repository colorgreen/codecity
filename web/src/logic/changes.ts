// Changes of a pull request on the map: one colour per status (modified blue, added green, deleted red, renamed
// yellow) with an icon so colour is never the only cue; marks on existing buildings, ghost buildings on the server's
// provisional sites, and an arrow between the two ends of a rename that changes area. Pure, no three.js.
import type { AnnexKind, Building, Change, ChangeDetail, ChangeReason, ChangeSite, ChangeStatus, ChangeTone, Turn } from '../types';
import { annexOfChange } from './homestead';
import type { XZ } from './polyline';

export type ShownStatus = Exclude<ChangeStatus, 'unknown'>;

export const CHANGE_STYLE: Record<ShownStatus, { color: number; css: string; icon: string; label: string; word: string; plural: string }> = {
  modified: { color: 0x2f7fe0, css: '#2f7fe0', icon: '✎', label: 'zmieniony', word: 'zmieniony', plural: 'zmienione' },
  added: { color: 0x2fa84f, css: '#2fa84f', icon: '＋', label: 'nowy', word: 'nowy', plural: 'nowe' },
  deleted: { color: 0xd9433a, css: '#d9433a', icon: '−', label: 'usunięty', word: 'usunięty', plural: 'usunięte' },
  renamed: { color: 0xf2c230, css: '#e0b21e', icon: '↷', label: 'przeniesiony lub przemianowany', word: 'przeniesiony', plural: 'przeniesione' },
};

/** The status of a change in one Polish word (zmieniony, nowy, usunięty, przeniesiony). */
export const statusWord = (s: ChangeStatus): string => CHANGE_STYLE[shownStatus(s)].word;
export const SHOWN: ShownStatus[] = ['modified', 'added', 'deleted', 'renamed'];

/** The status a change is drawn with: `unknown` reads as modified (something changed, we do not know what). */
export const shownStatus = (s: ChangeStatus): ShownStatus => (s === 'unknown' ? 'modified' : s);

export interface ChangeMark {
  status: ShownStatus;
  path: string;
  /** an existing building (coloured in place) */
  buildingId: string | null;
  /** a ghost on a provisional lot (a file with no building at the scanned ref, or the other end of a rename) */
  ghost: ChangeSite | null;
  /** the change is in this annex of the building (only the annex is coloured); null for the main file */
  annex: AnnexKind | null;
}

export interface ChangeArrow { from: XZ; to: XZ; path: string }

const centre = (r: { x: number; z: number; w: number; d: number }): XZ => [r.x + r.w / 2, r.z + r.d / 2];

/**
 * Marks for a list of changes (the latest change of a path wins), plus rename arrows. A renamed change whose building
 * is the old path points from that building to its site (where it will stand); when the building is the new path the
 * arrow comes from the site (where it stood).
 */
export function changeMarks(changes: Change[], building: (id: string) => (Pick<Building, 'path' | 'x' | 'z' | 'w' | 'd'> & Partial<Pick<Building, 'annexes'>>) | undefined): { marks: ChangeMark[]; arrows: ChangeArrow[] } {
  const latest = new Map<string, Change>();
  for (const c of changes) latest.set(c.path, c);
  const marks: ChangeMark[] = [], arrows: ChangeArrow[] = [];
  for (const c of latest.values()) {
    const status = shownStatus(c.status);
    const b = c.buildingId ? building(c.buildingId) : undefined;
    if (!b && !c.site) continue;
    // a satellite's change colours only its annex (the house stays as it is)
    const annex = b ? annexOfChange(c, { annexes: b.annexes ?? [] })?.kind ?? null : null;
    marks.push({ status, path: c.path, buildingId: b ? c.buildingId : null, ghost: c.site, annex });
    if (status === 'renamed' && b && c.site) {
      const isNew = b.path === c.path;
      arrows.push(isNew ? { from: centre(c.site), to: centre(b), path: c.path } : { from: centre(b), to: centre(c.site), path: c.path });
    }
  }
  return { marks, arrows };
}

/** How many changes of each status (for the legend of a turn). */
export function changeCounts(changes: Change[]): Record<ShownStatus, number> {
  const latest = new Map<string, ChangeStatus>();
  for (const c of changes) latest.set(c.path, c.status);
  const out: Record<ShownStatus, number> = { modified: 0, added: 0, deleted: 0, renamed: 0 };
  for (const s of latest.values()) out[shownStatus(s)]++;
  return out;
}

/** Ground box around the changes of a turn (or of one step): buildings and sites; null when none is on the map. */
export function changeBox(turn: Turn, building: (id: string) => Pick<Building, 'x' | 'z' | 'w' | 'd'> | undefined, step: number | null = null): [number, number, number, number] | null {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  const add = (r: { x: number; z: number; w: number; d: number }) => { x0 = Math.min(x0, r.x); z0 = Math.min(z0, r.z); x1 = Math.max(x1, r.x + r.w); z1 = Math.max(z1, r.z + r.d); };
  for (const [k, st] of turn.steps.entries()) for (const c of st.changes) {
    if (step !== null && k !== step) continue;
    const b = c.buildingId ? building(c.buildingId) : undefined;
    if (b) add(b);
    if (c.site) add(c.site);
  }
  return x0 <= x1 ? [x0, z0, x1, z1] : null;
}

/** The changes of one estate, for the far view: one badge with the counts in the four colours instead of many markers. */
export interface ChangeCluster {
  areaId: string;
  /** paths of the marks it stands for */
  paths: string[];
  counts: Record<ShownStatus, number>;
  /** where the badge stands: the middle of the changed buildings and sites */
  x: number; z: number;
  /** where each of its markers stands (their distance on screen decides whether they would merge) */
  points: [number, number][];
  /** the estate's rectangle (its size on screen decides between the badge and the markers) */
  rect: { x: number; z: number; w: number; d: number };
}

/**
 * Group the marks of a turn by estate (the area at depth 0 or 1 holding the building or site). `areaOf` gives a
 * mark's area, `estate` the estate of an area. Estates with a single change get no cluster (its marker stays).
 */
export function changeClusters(marks: ChangeMark[], where: (m: ChangeMark) => { areaId: string; x: number; z: number } | null,
  estate: (areaId: string) => { id: string; rect: ChangeCluster['rect'] } | null): ChangeCluster[] {
  const by = new Map<string, ChangeCluster & { sx: number; sz: number }>();
  for (const m of marks) {
    const p = where(m);
    const e = p ? estate(p.areaId) : null;
    if (!p || !e) continue;
    let c = by.get(e.id);
    if (!c) { c = { areaId: e.id, paths: [], counts: { modified: 0, added: 0, deleted: 0, renamed: 0 }, x: 0, z: 0, points: [], sx: 0, sz: 0, rect: e.rect }; by.set(e.id, c); }
    c.paths.push(m.path);
    c.points.push([p.x, p.z]);
    c.counts[m.status]++;
    c.sx += p.x; c.sz += p.z;
  }
  return [...by.values()].filter((c) => c.paths.length >= 2).map(({ sx, sz, ...c }) => ({ ...c, x: sx / c.paths.length, z: sz / c.paths.length }));
}

/** One change of the walk through a turn: its path and the step it first appears in. */
export interface WalkItem { path: string; step: number }

/**
 * Every change of a turn in step order, once per path (where it first appears), including changes with no building
 * and no site: the change card's "‹ Poprzednia · n z N · Następna ›" walks this list.
 */
export function changeWalk(turn: Pick<Turn, 'steps'> | null): WalkItem[] {
  const seen = new Set<string>(), out: WalkItem[] = [];
  for (const [k, s] of (turn?.steps ?? []).entries()) for (const c of s.changes) {
    if (!c.path || seen.has(c.path)) continue;
    seen.add(c.path);
    out.push({ path: c.path, step: k });
  }
  return out;
}

/** The latest change of `path` in a turn (a path changed in two steps reads as its last change). */
export function findChange(turn: Pick<Turn, 'steps'> | null, path: string): Change | null {
  let hit: Change | null = null;
  for (const s of turn?.steps ?? []) for (const c of s.changes) if (c.path === path) hit = c;
  return hit;
}

/** Position of `path` in the walk and its neighbours (null at the ends: the walk does not wrap). */
export function walkAt(walk: WalkItem[], path: string): { i: number; n: number; prev: WalkItem | null; next: WalkItem | null } {
  const i = walk.findIndex((w) => w.path === path);
  return { i, n: walk.length, prev: i > 0 ? walk[i - 1] : null, next: i >= 0 && i < walk.length - 1 ? walk[i + 1] : null };
}

const TONE_RANK: Record<ChangeTone, number> = { bad: 0, warn: 1, ok: 2 };

/** The reasons the card shows: worst first (the server's order kept within a tone), at most `n`; `rest` waits in "Więcej". */
export function topReasons(list: readonly ChangeReason[], n = 3): { top: ChangeReason[]; rest: ChangeReason[] } {
  const sorted = list.map((r, i) => ({ r, i })).sort((a, b) => TONE_RANK[a.r.tone] - TONE_RANK[b.r.tone] || a.i - b.i).map((x) => x.r);
  return { top: sorted.slice(0, n), rest: sorted.slice(n) };
}

export type DiffRowKind = 'hunk' | 'add' | 'del' | 'ctx' | 'meta';
export interface DiffRow { kind: DiffRowKind; text: string; no: number | null }

/**
 * Rows of a unified diff for the card: a hunk header, then its lines with the line number on the new side (none for
 * a removed line). `\ No newline at end of file` and similar are meta rows.
 */
export function diffRows(diff: ChangeDetail['diff']): DiffRow[] {
  const out: DiffRow[] = [];
  for (const h of diff?.hunks ?? []) {
    out.push({ kind: 'hunk', text: h.header, no: null });
    let n = h.newStart;
    for (const l of h.lines) {
      const c = l[0];
      if (c === '+') out.push({ kind: 'add', text: l.slice(1), no: n++ });
      // a removed line has no number on the new side (the gutter stays empty)
      else if (c === '-') out.push({ kind: 'del', text: l.slice(1), no: null });
      else if (c === '\\') out.push({ kind: 'meta', text: l, no: null });
      else out.push({ kind: 'ctx', text: c === ' ' ? l.slice(1) : l, no: n++ });
    }
  }
  return out;
}

/** CSS classes of the diff rows in the card: added lines green, removed red, the hunk header as a band. */
export const DIFF_CLASS: Record<DiffRowKind, string> = { hunk: 'dl dl-hunk', add: 'dl dl-add', del: 'dl dl-del', ctx: 'dl dl-ctx', meta: 'dl dl-meta' };
/** The sign in the gutter (colour is never the only cue). */
export const DIFF_SIGN: Record<DiffRowKind, string> = { hunk: '', add: '+', del: '−', ctx: '', meta: '' };
