// The prefab view of one file ("Wejdź do środka", double click, `?inside=<id>`): the camera flies into the building,
// the map camera is paused and a dedicated view shows the model on a turntable with the inside of the file around it.
// "Wyjdź" or Escape returns to the exact camera position you came from.
import type { App } from './app';
import type { View } from '../camera/rig';
import type { Sel } from './state';
import { PrefabView } from '../ui/prefabView';
import { modelTop } from '../logic/kinds';

const FLY_MS = 650;

export class PrefabController {
  buildingId: string | null = null;
  private saved: View | null = null;
  private view: PrefabView;
  private timer = 0;

  constructor(root: HTMLElement, private app: App) {
    this.view = new PrefabView(root, app, this);
  }

  get open(): boolean { return this.buildingId !== null; }

  /** Enter a building's prefab view. Inside the view this switches directly to another building. */
  async enter(id: string, instant = false): Promise<void> {
    const app = this.app, b = app.idx?.building(id);
    if (!b) return;
    clearTimeout(this.timer);
    const already = this.buildingId !== null;
    if (!already) this.saved = { ...app.stage.rig.cur };
    this.buildingId = id;
    app.input.enabled = false;
    if (app.sel?.t !== 'b' || app.sel.id !== id) { app.sel = { t: 'b', id }; app.streetContext = app.sel; }
    void app.loadDetail(id);
    const show = () => { this.view.show(id); app.sync(); };
    if (already || instant || app.reduced) { show(); return; }
    // fly in: down to the roof and into the door, then switch views
    const rig = app.stage.rig;
    rig.flyTo({ tx: b.x + b.w / 2, tz: b.z + b.d / 2, r: Math.max(8, modelTop(b) * 2.4), pitch: 1.1 }, false);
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
    const app = this.app, rig = app.stage.rig;
    app.input.enabled = true;
    if (this.saved) { rig.cur = { ...this.saved }; rig.goal = { ...this.saved }; rig.apply(); }
    this.saved = null;
    if (target) app.select(target, true);
    else app.sync();
    app.stage.wake();
  }

  render(): void { if (this.open) this.view.render(); }
}
