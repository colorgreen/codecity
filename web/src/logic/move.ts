// Moving an estate by hand: may it stand here? The client checks the contract's distance rules so the ghost turns
// green or red while it follows the pointer; the server has the last word (its 409 `overlap` / `outside`). Pure.
import type { Area, Building, Rect, World } from '../types';
import { inRing, rectGap, rectInside, rectRiverDist, ringDist, riverSide } from './coast';
import type { XZ } from './polyline';

/** The contract's minimum clear distances (docs/contract.md, "Areas and spacing"). */
export const MOVE_GAP = { top: 14, sibling: 7, building: 3, border: 3, coast: 12, islands: 30 } as const;

export type MoveCode = 'overlap' | 'outside';
export type MoveCheck = { ok: true } | { ok: false; code: MoveCode; reason: string };

const centre = (r: Rect): XZ => [r.x + r.w / 2, r.z + r.d / 2];
const m = (v: number) => `${Math.max(0, Math.floor(v))} m`;

/** The area's rectangle with its minimum corner at (x, z). */
export const movedRect = (a: Pick<Area, 'rect'>, x: number, z: number): Rect => ({ x, z, w: a.rect.w, d: a.rect.d });

/**
 * Whether `areaId` may stand with its minimum corner at (x, z). A top-level area keeps 14 m from the other top-level
 * areas of its island, stays on its bank (and clear of the river by the coast margin), keeps away from other
 * islands and does not leave its island far behind; a nested area stays inside its parent (3 m from the border),
 * 7 m from its siblings and 3 m from the parent's own buildings.
 */
export function moveCheck(w: Pick<World, 'areas' | 'buildings' | 'terrain'>, areaId: string, x: number, z: number): MoveCheck {
  const a = w.areas.find((v) => v.id === areaId);
  if (!a) return { ok: false, code: 'outside', reason: 'Nie ma takiego osiedla.' };
  const r = movedRect(a, x, z);
  const inSubtree = subtree(w.areas, a.id);
  if (!a.parentId) {
    for (const o of w.areas) {
      if (o.parentId || o.id === a.id) continue;
      const gap = rectGap(r, o.rect);
      if (o.cityId === a.cityId && gap < MOVE_GAP.top) return { ok: false, code: 'overlap', reason: `Za blisko osiedla ${o.name}: ${m(gap)}, potrzeba ${MOVE_GAP.top} m.` };
      if (o.cityId !== a.cityId && gap < MOVE_GAP.islands) return { ok: false, code: 'overlap', reason: `Za blisko innej wyspy (${o.name}): ${m(gap)}, potrzeba ${MOVE_GAP.islands} m.` };
    }
    const river = w.terrain.river;
    if (river && river.points.length >= 2) {
      const before = riverSide(centre(a.rect), river), after = riverSide(centre(r), river);
      const clear = rectRiverDist(r, river) - river.width / 2;
      if (before !== after || clear <= 0) return { ok: false, code: 'outside', reason: 'Osiedle zostaje na swoim brzegu rzeki.' };
      if (clear < MOVE_GAP.coast) return { ok: false, code: 'outside', reason: `Za blisko rzeki: ${m(clear)} od brzegu, potrzeba ${MOVE_GAP.coast} m.` };
    }
    const island = w.terrain.islands.find((i) => i.cityId === a.cityId);
    if (island && island.outline.length >= 3) {
      const c = centre(r);
      const off = inRing(c, island.outline) ? 0 : ringDist(c, island.outline);
      // the coast follows the area, but an estate does not swim away from its island
      if (off > Math.max(r.w, r.d) / 2 + 2 * MOVE_GAP.coast) return { ok: false, code: 'outside', reason: 'Za daleko od wyspy: osiedle zostaje na swojej wyspie.' };
    }
    return { ok: true };
  }
  const parent = w.areas.find((v) => v.id === a.parentId);
  if (!parent) return { ok: true };
  if (!rectInside(r, parent.rect, MOVE_GAP.border)) return { ok: false, code: 'outside', reason: `Poza osiedlem ${parent.name}: zostaw ${MOVE_GAP.border} m od jego granicy.` };
  for (const o of w.areas) {
    if (o.parentId !== parent.id || o.id === a.id) continue;
    const gap = rectGap(r, o.rect);
    if (gap < MOVE_GAP.sibling) return { ok: false, code: 'overlap', reason: `Za blisko osiedla ${o.name}: ${m(gap)}, potrzeba ${MOVE_GAP.sibling} m.` };
  }
  for (const b of w.buildings) {
    if (b.areaId !== parent.id || inSubtree.has(b.areaId)) continue;
    const gap = rectGap(r, b);
    if (gap < MOVE_GAP.building) return { ok: false, code: 'overlap', reason: `Za blisko budynku ${b.name}: ${m(gap)}, potrzeba ${MOVE_GAP.building} m.` };
  }
  return { ok: true };
}

/** Ids of an area and all areas below it. */
export function subtree(areas: Pick<Area, 'id' | 'parentId'>[], id: string): Set<string> {
  const out = new Set([id]);
  for (let grew = true; grew;) {
    grew = false;
    for (const a of areas) if (a.parentId && out.has(a.parentId) && !out.has(a.id)) { out.add(a.id); grew = true; }
  }
  return out;
}

/** What the ghost shows, relative to the area's minimum corner: the outlines of the area and its sub-areas, and the
 * footprints of every building that moves with it. */
export function ghostShape(w: Pick<World, 'areas' | 'buildings'>, areaId: string): { areas: (Rect & { depth: number })[]; buildings: Rect[] } {
  const a = w.areas.find((v) => v.id === areaId);
  if (!a) return { areas: [], buildings: [] };
  const ids = subtree(w.areas, areaId);
  const rel = (r: Rect): Rect => ({ x: r.x - a.rect.x, z: r.z - a.rect.z, w: r.w, d: r.d });
  return {
    areas: w.areas.filter((s) => ids.has(s.id)).map((s) => ({ ...rel(s.rect), depth: s.depth - a.depth })),
    buildings: w.buildings.filter((b: Building) => ids.has(b.areaId)).map(rel),
  };
}

/** Polish text of a server error of the move endpoint. */
export function moveErrorText(code: string, message?: string): string {
  if (code === 'overlap') return 'Nie da się postawić: za blisko innego osiedla albo budynku.';
  if (code === 'outside') return 'Nie da się postawić: poza osiedlem nadrzędnym albo poza swoim brzegiem.';
  if (code === 'not_found') return 'Tego osiedla już nie ma na mapie: odśwież widok.';
  if (code === 'bad_request') return 'Serwer nie przyjął tego miejsca.';
  return 'Nie udało się przenieść osiedla' + (message ? ': ' + message : '.');
}

/** The calls a move needs: posting a position and (a newer server) giving the area back to the planner. */
export interface MoveApi {
  moveArea?(key: string, areaId: string, x: number, z: number): Promise<unknown>;
  resetMove?(key: string, areaId: string): Promise<unknown>;
}

/**
 * How to undo a move: an area that was not moved by hand before goes back to the planner (DELETE, the move leaves no
 * trace); one that already stood where the owner put it gets its previous coordinates back. A server without the
 * reset endpoint falls back to posting the previous coordinates.
 */
export function undoStep(wasMoved: boolean, prev: { x: number; z: number }, api: MoveApi): { kind: 'reset' } | { kind: 'move'; x: number; z: number } {
  return !wasMoved && api.resetMove ? { kind: 'reset' } : { kind: 'move', x: prev.x, z: prev.z };
}

/** Undo a move through the API (see `undoStep`). */
export async function undoMove(api: MoveApi, key: string, areaId: string, wasMoved: boolean, prev: { x: number; z: number }): Promise<void> {
  const step = undoStep(wasMoved, prev, api);
  if (step.kind === 'reset') await api.resetMove!(key, areaId);
  else if (api.moveArea) await api.moveArea(key, areaId, step.x, step.z);
  else throw new Error('Ten serwer nie pozwala przestawiać osiedli.');
}

/** The server refused to give an area back to the planner: another estate has since been moved onto its planned place. */
export const RESET_OVERLAP = 'Nie da się przywrócić: na miejscu z planu stoi teraz inne osiedle. Przenieś je najpierw.';

const codeOf = (e: unknown): string => (e && typeof e === 'object' && typeof (e as { code?: unknown }).code === 'string' ? (e as { code: string }).code : '');

/** Polish text of a failed undo or "Przywróć położenie z planu": a reset (DELETE) answered `overlap` leaves the area where it is. */
export function undoErrorText(e: unknown, reset: boolean): string {
  const code = codeOf(e), message = e instanceof Error ? e.message : undefined;
  return reset && code === 'overlap' ? RESET_OVERLAP : moveErrorText(code, message);
}
