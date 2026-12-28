// The change card's data and moves: what the change of one file does (fetched once per PR and path), whether its
// diff is open, and the walk through the turn's changes in step order, flying to each.
import type { App } from './app';
import type { Building, Change, ChangeDetail, ChangeSite } from '../types';
import { ApiError } from '../data/source';
import { changeMarks, changeWalk, findChange, walkAt, type WalkItem } from '../logic/changes';
import { afterMarks } from '../logic/after';
import { flyToBox, flyToSel } from './camera';

export type ChangeLoad = { state: 'loading' } | { state: 'ok'; detail: ChangeDetail } | { state: 'error'; message: string };

/** Polish text for a failed change request (the server's own Polish message when it sends one). */
export function changeError(e: unknown): string {
  if (!(e instanceof ApiError)) return 'Nie udało się wczytać zmiany.';
  if (e.code === 'network') return e.message;
  // an older server: the route itself is unknown (its generic 404), or the method is not served
  const noRoute = (e.status === 404 && (e.code.startsWith('http_') || /zasobu API/.test(e.message))) || e.status === 405 || e.status === 501;
  if (noRoute) return 'Ten serwer nie pokazuje jeszcze, co robi zmiana pliku.';
  if (e.status === 403 || /sensitive|forbidden/.test(e.code)) return 'Tego pliku Code City nie pokazuje (wrażliwa ścieżka).';
  if (e.status >= 500) return 'Serwer nie policzył tej zmiany. Spróbuj ponownie za chwilę.';
  return e.message || 'Nie udało się wczytać zmiany.';
}

export class ChangeController {
  private cache = new Map<string, ChangeLoad>();
  /** paths whose diff is open in the card */
  private open = new Set<string>();

  constructor(private app: App) {}

  private key(path: string): string { return `${this.app.key}|${this.app.turnCtl.turn?.pr.id ?? ''}|${path}`; }

  /** What the card knows about the change of `path`; starts the request the first time. */
  load(path: string): ChangeLoad {
    const k = this.key(path), hit = this.cache.get(k);
    if (hit) return hit;
    const t = this.app.turnCtl.turn, src = this.app.source;
    if (!t || !src.change) {
      const r: ChangeLoad = { state: 'error', message: t ? 'Ten serwer nie pokazuje jeszcze, co robi zmiana pliku.' : 'Otwórz PR, żeby zobaczyć jego zmiany.' };
      return r;
    }
    const loading: ChangeLoad = { state: 'loading' };
    this.cache.set(k, loading);
    src.change(this.app.key, t.pr.id, path).then(
      (detail) => { this.cache.set(k, { state: 'ok', detail }); },
      (e) => { this.cache.set(k, { state: 'error', message: changeError(e) }); },
    ).finally(() => {
      // the change card waits for it, and so do the marked lines of the code inside the building
      if ((this.app.sel?.t === 'ch' && this.key(this.app.sel.id) === k) || (this.app.prefab.path !== null && this.key(this.app.prefab.path) === k)) this.app.sync();
    });
    return loading;
  }

  /** Forget a failed answer and ask again ("Spróbuj ponownie"). */
  retry(path: string): void {
    this.cache.delete(this.key(path));
    this.app.sync();
  }

  /** Drop everything (a new project or PR). */
  clear(): void { this.cache.clear(); this.open.clear(); }

  diffOpen(path: string): boolean { return this.open.has(path); }
  toggleDiff(path: string): void {
    if (this.open.has(path)) this.open.delete(path); else this.open.add(path);
    this.app.sync();
  }

  /** Every change of the open turn in step order (the walk of the card). */
  get walk(): WalkItem[] { return changeWalk(this.app.turnCtl.turn); }

  /** The turn's change of `path` (its latest one). */
  change(path: string): Change | null { return findChange(this.app.turnCtl.turn, path); }

  /**
   * Where the change stands on the map drawn now: its building (in "Po" of a refactor the after-world's building
   * with that path) or its ghost's provisional site; null for a file with neither (data-only files, docs).
   */
  where(path: string): { building: Building | null; site: ChangeSite | null } | null {
    const app = this.app, t = app.turnCtl.turn, idx = app.idx;
    const c = this.change(path);
    if (!t || !idx || !c) return null;
    const before = app.turnCtl.view === 'po' ? app.turnCtl.beforeWorld : null;
    const m = before
      ? afterMarks({ steps: [{ index: 0, title: '', layer: 'other', changes: [c] }] }, before, app.world!).marks[0]
      : changeMarks([c], (id) => idx.building(id)).marks[0];
    if (!m) return null;
    const building = m.buildingId ? idx.building(m.buildingId) ?? null : null;
    return { building, site: building ? null : m.ghost };
  }

  /** Open the change card of `path`; with `fly` the camera goes to its building or ghost. A change of a later step
   *  in the step replay moves the replay to its step, so its mark is on the map. */
  select(path: string, fly = true): void {
    const tc = this.app.turnCtl, t = tc.turn;
    const item = this.walk.find((w) => w.path === path);
    if (t && item && t.phase === 'build' && !tc.whole && tc.view !== 'po' && item.step !== tc.step) { tc.stopAuto(); tc.step = item.step; }
    this.app.select({ t: 'ch', id: path }, false);
    if (fly) this.flyTo(path);
  }

  /** The camera to a change: its building as for a building, its ghost's lot with some air; nothing when it has no place. */
  flyTo(path: string): void {
    const w = this.where(path);
    if (w?.building) flyToSel(this.app, { t: 'b', id: w.building.id });
    else if (w?.site) flyToBox(this.app, w.site.x - 10, w.site.z - 10, w.site.x + w.site.w + 10, w.site.z + w.site.d + 10, 45);
  }

  /** The previous or next change of the walk (from the open change card); false at the end of the walk. */
  step(dir: -1 | 1): boolean {
    const s = this.app.sel;
    if (s?.t !== 'ch') return false;
    const at = walkAt(this.walk, s.id);
    const to = dir < 0 ? at.prev : at.next;
    if (!to) return false;
    this.select(to.path);
    return true;
  }
}
