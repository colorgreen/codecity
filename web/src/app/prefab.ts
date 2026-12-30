// The inside of a building ("Wejdź do środka", double click, `?inside=<id>`): the camera flies into the building,
// the map camera is paused and a dedicated view shows the whole source of the file on the right, its most important
// facts and actions on the left, the model on a turntable in the middle and a strip of metrics under it.
// "Wróć do miasta" or Escape (the Escape stack, app/escape.ts) returns to the exact camera position you came from.
import type { App } from './app';
import type { View } from '../camera/rig';
import { centred } from './camera';
import type { Sel } from './state';
import { PrefabView } from '../ui/prefabView';
import { modelTop } from '../logic/kinds';
import { functionRange, loadWhole, type SourceText } from '../logic/sourceFile';
import { ApiError } from '../data/source';

const FLY_MS = 650;

export type SourceLoad = { state: 'loading' } | { state: 'ok'; text: SourceText } | { state: 'error'; message: string };

function sourceError(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 403) return 'Tego pliku Code City nie pokazuje (wrażliwa ścieżka).';
    if (e.code === 'binary') return 'To plik binarny: nie ma czego pokazać.';
    if (e.code === 'not_tracked') return 'Tego pliku nie ma w repozytorium na tej wersji.';
    if (e.code === 'network') return e.message;
  }
  return 'Nie udało się wczytać kodu pliku.';
}

export class PrefabController {
  buildingId: string | null = null;
  /** the line the code panel is focused on (a function or a finding), with the range it highlights */
  focus: { from: number; to: number } | null = null;
  private saved: View | null = null;
  private view: PrefabView;
  private timer = 0;
  private sources = new Map<string, SourceLoad>();

  constructor(root: HTMLElement, private app: App) {
    this.view = new PrefabView(root, app, this);
  }

  get open(): boolean { return this.buildingId !== null; }
  /** the path of the file inside which the owner stands */
  get path(): string | null { return this.buildingId ? this.app.idx?.building(this.buildingId)?.path ?? null : null; }

  /** The whole source of a file (read once per project and path, in chunks; see logic/sourceFile.ts). */
  source(path: string): SourceLoad {
    const app = this.app, k = `${app.key}|${path}`, hit = this.sources.get(k);
    if (hit) return hit;
    const loading: SourceLoad = { state: 'loading' };
    this.sources.set(k, loading);
    loadWhole((line, context) => app.source.source(app.key, path, line, context)).then(
      (text) => { this.sources.set(k, { state: 'ok', text }); },
      (e) => { this.sources.set(k, { state: 'error', message: sourceError(e) }); },
    ).finally(() => { if (this.path === path) app.sync(); });
    return loading;
  }

  /** Forget a failed read and try again. */
  retrySource(path: string): void { this.sources.delete(`${this.app.key}|${path}`); this.app.sync(); }

  /** Scroll the code to a line range and light it (a function of the list, a finding). */
  focusLines(from: number, to = from): void {
    this.focus = { from, to };
    this.view.focusCode(true);
    // the list of functions marks the focused one
    this.app.sync();
  }

  /** Enter a building and show its code at a line (a class or function picked in the search): the function that
   *  starts there is lit whole. */
  async openAt(id: string, line: number): Promise<void> {
    await this.enter(id);
    if (this.buildingId !== id) return;
    const fns = [...(this.app.details.get(id)?.functions ?? [])].sort((a, z) => a.line - z.line);
    const i = fns.findIndex((f) => f.line === line);
    this.focusLines(...(i >= 0 ? functionRange(fns, i, Infinity) : [line, line] as [number, number]));
  }

  /** Enter a building's prefab view. Inside the view this switches directly to another building. */
  async enter(id: string, instant = false): Promise<void> {
    const app = this.app, b = app.idx?.building(id);
    if (!b) return;
    clearTimeout(this.timer);
    const already = this.buildingId !== null;
    if (!already) this.saved = { ...app.stage.rig.cur };
    if (this.buildingId !== id) this.focus = null;
    this.buildingId = id;
    app.input.enabled = false;
    if (app.sel?.t !== 'b' || app.sel.id !== id) { app.sel = { t: 'b', id }; app.streetContext = app.sel; }
    void app.loadDetail(id);
    const show = () => { this.view.show(id); app.sync(); };
    if (already || instant || app.reduced) { show(); return; }
    // fly in: down to the roof and into the door, then switch views
    const rig = app.stage.rig;
    rig.flyTo(centred(app, { tx: b.x + b.w / 2, tz: b.z + b.d / 2, r: Math.max(8, modelTop(b) * 2.4), yaw: rig.goal.yaw, pitch: 1.1 }), false);
    app.stage.wake();
    app.sync();
    this.timer = window.setTimeout(show, FLY_MS);
  }

  /** Leave the view; with a target, fly to it on the map (an estate or a building), otherwise back to where you were. */
  exit(target?: Sel): void {
    clearTimeout(this.timer);
    if (this.buildingId === null) return;
    this.view.hide();
    this.buildingId = null;
    this.focus = null;
    const app = this.app, rig = app.stage.rig;
    app.input.enabled = true;
    if (this.saved) { rig.cur = { ...this.saved }; rig.goal = { ...this.saved }; rig.apply(); }
    this.saved = null;
    if (target) app.select(target, true);
    else app.sync();
    app.stage.wake();
  }

  /** A new project: its files are other files. */
  clear(): void { this.sources.clear(); }

  render(): void { if (this.open) this.view.render(); }
}
