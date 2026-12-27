// Changes of a pull request on the map: one colour per status (modified blue, added green, deleted red, renamed
// yellow) with an icon so colour is never the only cue; marks on existing buildings, ghost buildings on the server's
// provisional sites, and an arrow between the two ends of a rename that changes area. Pure, no three.js.
import type { Building, Change, ChangeSite, ChangeStatus, Turn } from '../types';
import type { XZ } from './polyline';

export type ShownStatus = Exclude<ChangeStatus, 'unknown'>;

export const CHANGE_STYLE: Record<ShownStatus, { color: number; css: string; icon: string; label: string; plural: string }> = {
  modified: { color: 0x2f7fe0, css: '#2f7fe0', icon: '✎', label: 'zmieniony', plural: 'zmienione' },
  added: { color: 0x2fa84f, css: '#2fa84f', icon: '＋', label: 'nowy', plural: 'nowe' },
  deleted: { color: 0xd9433a, css: '#d9433a', icon: '−', label: 'usunięty', plural: 'usunięte' },
  renamed: { color: 0xf2c230, css: '#e0b21e', icon: '↷', label: 'przeniesiony lub przemianowany', plural: 'przeniesione' },
};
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
}

export interface ChangeArrow { from: XZ; to: XZ; path: string }

const centre = (r: { x: number; z: number; w: number; d: number }): XZ => [r.x + r.w / 2, r.z + r.d / 2];

/**
 * Marks for a list of changes (the latest change of a path wins), plus rename arrows. A renamed change whose building
 * is the old path points from that building to its site (where it will stand); when the building is the new path the
 * arrow comes from the site (where it stood).
 */
export function changeMarks(changes: Change[], building: (id: string) => Pick<Building, 'path' | 'x' | 'z' | 'w' | 'd'> | undefined): { marks: ChangeMark[]; arrows: ChangeArrow[] } {
  const latest = new Map<string, Change>();
  for (const c of changes) latest.set(c.path, c);
  const marks: ChangeMark[] = [], arrows: ChangeArrow[] = [];
  for (const c of latest.values()) {
    const status = shownStatus(c.status);
    const b = c.buildingId ? building(c.buildingId) : undefined;
    if (!b && !c.site) continue;
    marks.push({ status, path: c.path, buildingId: b ? c.buildingId : null, ghost: c.site });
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
