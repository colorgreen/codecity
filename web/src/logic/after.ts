// "Przed | Po" of a refactor proposal (docs/contract.md, "The town after a pull request"): the same change colours on
// the town after the PR. A change is matched to its building there by path (a moved file by its new path); the lots
// the moved and deleted files leave stay as empty lots; estates that exist only after the PR are new. Pure logic.
import type { Area, Building, Change, Rect, Turn, World } from '../types';
import { shownStatus, type ChangeMark } from './changes';
import { annexOfChange } from './homestead';

export type TurnView = 'przed' | 'po';

/** The view in the URL: `view=po` (anything else is "Przed"). */
export const viewOf = (q: URLSearchParams): TurnView => (q.get('view') === 'po' ? 'po' : 'przed');

/** A lot a building leaves in the town after the PR (yellow: moved away, red: deleted). */
export interface EmptyLot { path: string; status: 'renamed' | 'deleted'; rect: Rect }

export interface AfterMarks { marks: ChangeMark[]; empty: EmptyLot[]; newAreas: Area[] }

type B = Pick<Building, 'id' | 'path' | 'x' | 'z' | 'w' | 'd' | 'annexes'>;

/** The latest change of every path of a turn (as the map shows them). */
export function latestChanges(turn: Pick<Turn, 'steps'>): Change[] {
  const latest = new Map<string, Change>();
  for (const s of turn.steps) for (const c of s.changes) latest.set(c.path, c);
  return [...latest.values()];
}

/**
 * Marks of a turn's changes on the town after the PR. A change finds its building there by its path, else (a
 * satellite) by the path of an annex, else (a server that sends the old path) by `from`; deleted files and files the
 * after-world does not know get no mark. A renamed or deleted file whose old building stood elsewhere leaves an empty
 * lot (the old building's footprint in the current town). Areas whose path the current town does not know are new.
 */
export function afterMarks(turn: Pick<Turn, 'steps'>, before: { buildings: readonly B[]; areas: readonly Pick<Area, 'path'>[] }, after: { buildings: readonly B[]; areas: readonly Area[] }): AfterMarks {
  const byPath = new Map(after.buildings.map((b) => [b.path, b]));
  const byAnnex = new Map<string, B>();
  for (const b of after.buildings) for (const a of b.annexes ?? []) if (a.path) byAnnex.set(a.path, b);
  const beforeById = new Map(before.buildings.map((b) => [b.id, b]));
  const beforeByPath = new Map(before.buildings.map((b) => [b.path, b]));
  const marks: ChangeMark[] = [], empty: EmptyLot[] = [];
  for (const c of latestChanges(turn)) {
    const status = shownStatus(c.status);
    const old = (c.buildingId ? beforeById.get(c.buildingId) : undefined) ?? (c.from ? beforeByPath.get(c.from) : undefined) ?? (status === 'deleted' ? beforeByPath.get(c.path) : undefined);
    if (status === 'deleted') {
      if (old && !c.annex && !byPath.has(old.path)) empty.push({ path: c.path, status: 'deleted', rect: rectOf(old) });
      continue;
    }
    const b = byPath.get(c.path) ?? byAnnex.get(c.path) ?? (c.from ? byPath.get(c.from) : undefined);
    if (b) {
      const annex = annexOfChange(c, b);
      marks.push({ status, path: c.path, buildingId: b.id, ghost: null, annex: annex?.kind ?? null });
    }
    // a moved building's old lot (when its old building is not the one it stands in now)
    if (status === 'renamed' && old && (!b || old.path !== b.path) && !byPath.has(old.path)) empty.push({ path: c.path, status: 'renamed', rect: rectOf(old) });
  }
  const known = new Set(before.areas.map((a) => a.path));
  const newAreas = after.areas.filter((a) => a.path && !known.has(a.path));
  return { marks, empty, newAreas };
}

const rectOf = (b: Pick<Building, 'x' | 'z' | 'w' | 'd'>): Rect => ({ x: b.x, z: b.z, w: b.w, d: b.d });

/**
 * The area to fly to for a context line in the current view: its own id there, else (an estate the view does not
 * have) the rectangle of the other world's area (geography is stable, so it stands at the same place).
 */
export function contextTarget(ctx: { areaIdBefore: string | null; areaIdAfter: string | null }, view: TurnView,
  area: (id: string) => Pick<Area, 'id' | 'rect'> | undefined, other: World | null): { areaId: string | null; rect: Rect | null } {
  const mine = view === 'po' ? ctx.areaIdAfter : ctx.areaIdBefore, theirs = view === 'po' ? ctx.areaIdBefore : ctx.areaIdAfter;
  const a = mine ? area(mine) : undefined;
  if (a) return { areaId: a.id, rect: a.rect };
  const o = theirs ? other?.areas.find((x) => x.id === theirs) : undefined;
  return { areaId: null, rect: o?.rect ?? null };
}
