// "Przenieś": moving an estate by hand. The ghost follows the mouse until a click puts it down (a tap on a touch
// screen puts it where the finger was); camera gestures keep working. The bar confirms ("Postaw tutaj") or cancels
// (also Esc). Confirming asks the server, reloads the world keeping the camera and the selection and offers "Cofnij".
import type { App } from './app';
import { h } from '../ui/dom';
import { toast } from '../ui/dom';
import { flyToBox } from './camera';
import { ApiError } from '../data/source';
import { ghostShape, moveCheck, moveErrorText, undoErrorText, undoMove, undoStep, type MoveCheck } from '../logic/move';
import { WorldIndex } from '../logic/worldIndex';
import { buildIndex } from '../logic/search';

export class MoveController {
  areaId: string | null = null;
  private x = 0;
  private z = 0;
  /** put down by a click or tap (the ghost stops following the mouse) */
  private pinned = false;
  private check: MoveCheck = { ok: true };
  private busy = false;
  el: HTMLElement;

  constructor(root: HTMLElement, private app: App) {
    this.el = h('section', { class: 'movebar', hidden: true, role: 'region', 'aria-label': 'Przenoszenie osiedla' });
    root.append(this.el);
  }

  get active(): boolean { return this.areaId !== null; }

  /** Whether the current source can move estates at all (an older server cannot). */
  get available(): boolean { return !!this.app.source.moveArea; }

  start(areaId: string): void {
    const a = this.app.idx?.area(areaId);
    if (!a || !this.app.world) return;
    if (!this.available) { toast('Ten serwer nie pozwala przestawiać osiedli.', 'error'); return; }
    if (this.app.prefab.open) this.app.prefab.exit();
    this.areaId = areaId;
    this.x = a.rect.x; this.z = a.rect.z;
    this.pinned = false;
    this.app.stage.ghost.show(ghostShape(this.app.world, areaId));
    this.update();
    // step back so there is room around the estate to put it down (the cards are out of the way now)
    const g = Math.max(30, Math.max(a.rect.w, a.rect.d) * 0.8);
    flyToBox(this.app, a.rect.x - g, a.rect.z - g, a.rect.x + a.rect.w + g, a.rect.z + a.rect.d + g, 60);
  }

  /** The mouse moved over the map: the ghost follows until it is put down. */
  hover(sx: number, sy: number): void {
    if (!this.active || this.pinned) return;
    this.moveTo(sx, sy);
  }

  /** A click or tap on the map: put the ghost there. */
  click(sx: number, sy: number): void {
    if (!this.active) return;
    this.pinned = true;
    this.moveTo(sx, sy);
  }

  private moveTo(sx: number, sy: number): void {
    const a = this.app.idx?.area(this.areaId);
    const host = this.app.stage.renderer.domElement;
    const g = this.app.stage.rig.groundAt((sx / host.clientWidth) * 2 - 1, -(sy / host.clientHeight) * 2 + 1);
    if (!a || !g) return;
    // the pointer holds the middle of the estate; corners snap to half metres
    this.x = Math.round((g.x - a.rect.w / 2) * 2) / 2;
    this.z = Math.round((g.z - a.rect.d / 2) * 2) / 2;
    this.update();
  }

  private update(): void {
    const a = this.app.idx?.area(this.areaId);
    if (!a || !this.app.world) return;
    const same = this.x === a.rect.x && this.z === a.rect.z;
    this.check = same ? { ok: true } : moveCheck(this.app.world, a.id, this.x, this.z);
    this.app.stage.ghost.place(this.x, this.z, this.check.ok);
    this.app.stage.wake();
    this.render();
  }

  cancel(): void {
    if (!this.active) return;
    this.areaId = null;
    this.app.stage.ghost.hide();
    this.app.stage.wake();
    this.render();
  }

  async confirm(): Promise<void> {
    const app = this.app, a = app.idx?.area(this.areaId);
    if (!a || this.busy || !app.source.moveArea) return;
    if (!this.check.ok) { toast(this.check.reason, 'error'); return; }
    if (this.x === a.rect.x && this.z === a.rect.z) { this.cancel(); return; }
    this.busy = true;
    this.render();
    try {
      const key = app.key, id = a.id, name = a.name, wasMoved = !!a.moved;
      const res = await app.source.moveArea(key, id, this.x, this.z);
      const prev = Number.isFinite(res.previous.x) ? res.previous : { x: a.rect.x, z: a.rect.z };
      this.areaId = null;
      app.stage.ghost.hide();
      await this.reload();
      toast(`Przeniesiono osiedle ${name}.`, 'info', { label: 'Cofnij', run: () => void this.undo(key, id, name, wasMoved, prev) });
    } catch (e) {
      toast(e instanceof ApiError ? moveErrorText(e.code, e.message) : moveErrorText('', (e as Error).message), 'error');
    } finally {
      this.busy = false;
      this.render();
    }
  }

  private async undo(key: string, id: string, name: string, wasMoved: boolean, prev: { x: number; z: number }): Promise<void> {
    if (!this.app.source.moveArea || key !== this.app.key) return;
    try {
      await undoMove(this.app.source, key, id, wasMoved, prev);
      await this.reload();
      toast(`Osiedle ${name} wróciło na miejsce.`);
    } catch (e) {
      // a refused reset (409 overlap) changes nothing: the area stays where it is
      toast(undoErrorText(e, undoStep(wasMoved, prev, this.app.source).kind === 'reset'), 'error');
    }
  }

  /** Whether the server can give an area back to the planner. */
  get canReset(): boolean { return !!this.app.source.resetMove; }

  /** "Przywróć położenie z planu": forget the manual position of an area (DELETE), reload and offer nothing to undo. */
  async restore(areaId: string): Promise<void> {
    const app = this.app, a = app.idx?.area(areaId);
    if (!a || this.busy || !app.source.resetMove) return;
    this.busy = true;
    try {
      await app.source.resetMove(app.key, areaId);
      await this.reload();
      toast(`Osiedle ${a.name} stoi znowu tam, gdzie je postawił plan.`);
    } catch (e) {
      toast(undoErrorText(e, true), 'error');
    } finally {
      this.busy = false;
    }
  }

  /** Fetch the world again keeping the camera and, if it still exists, the selection. */
  private async reload(): Promise<void> {
    const app = this.app;
    const world = await app.source.world(app.key);
    const view = { ...app.stage.rig.cur };
    app.world = world;
    app.idx = new WorldIndex(world);
    app.searchIndex = buildIndex(world);
    app.details.clear();
    app.streetLoader.reset();
    app.rebuildScene();
    app.stage.rig.flyTo(view, true);
    void app.insights.load();
    app.sync();
  }

  render(): void {
    const a = this.app.idx?.area(this.areaId);
    this.el.hidden = !a;
    document.body.classList.toggle('moving', !!a);
    if (!a) { this.el.replaceChildren(); return; }
    const touch = this.app.compact || matchMedia?.('(pointer: coarse)').matches;
    const hint = !this.pinned ? (touch ? 'Stuknij miejsce na mapie, potem „Postaw tutaj”.' : 'Prowadź myszą i kliknij, żeby położyć; potem „Postaw tutaj”.') : null;
    const state = this.check.ok ? h('span', { class: 'mv-ok' }, '✓ można tu postawić') : h('span', { class: 'mv-bad' }, '✕ ' + this.check.reason);
    this.el.replaceChildren(
      h('div', { class: 'mv-text' }, h('strong', null, 'Przenoszenie: ' + a.name), h('div', { class: 'mv-state' }, state), hint ? h('div', { class: 'muted small' }, hint) : null),
      h('div', { class: 'mv-ctrls' },
        h('button', { class: 'btn', type: 'button', onclick: () => this.cancel(), title: 'Anuluj (Esc)' }, 'Anuluj'),
        h('button', { class: 'btn primary', type: 'button', onclick: () => void this.confirm(), disabled: !this.check.ok || this.busy, title: 'Postaw osiedle w tym miejscu' },
          this.busy ? 'Stawiam…' : 'Postaw tutaj')));
  }
}
