// The keyboard side of the Escape stack (logic/escape.ts): one capture listener for the whole app. Overlays push
// their own layers; the app's levels are wired here.
import type { App } from './app';
import { DoubleEsc, escLevels, escStack, isTextField } from '../logic/escape';
import { toast } from '../ui/dom';

export function installEscape(app: App): void {
  const dbl = new DoubleEsc(2000);
  escStack.setLevels(escLevels({
    moving: () => app.move.active, cancelMove: () => app.move.cancel(),
    touring: () => app.tour.escOpen, tourEscape: () => app.tour.escape(),
    diffOpen: () => app.sel?.t === 'ch' && app.changeCtl.diffOpen(app.sel.id),
    closeDiff: () => { if (app.sel?.t === 'ch') app.changeCtl.toggleDiff(app.sel.id); },
    inside: () => app.prefab.open, leaveInside: () => app.prefab.exit(),
    selected: () => !!app.sel, deselect: () => app.deselect(),
    panelOpen: () => app.panel.isOpen, closePanel: () => app.closePanel(),
    matrixOpen: () => app.matrix.open && !app.matrix.min, closeMatrix: () => app.matrix.close(),
    chronicleOpen: () => app.chronicle.open, closeChronicle: () => app.chronicle.close(),
    inTurn: () => !!app.turnCtl.turn, leaveTurn: () => app.turnCtl.leave(),
    hint: (msg) => toast(msg),
    now: () => performance.now(),
  }, dbl));
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target as HTMLElement | null;
    // a text field that is not a layer of its own just gives the focus back to the map
    if (!escStack.depth && isTextField(t as HTMLInputElement | null)) { t!.blur(); e.preventDefault(); e.stopImmediatePropagation(); return; }
    const id = escStack.escape();
    if (id !== 'turn') dbl.disarm();
    if (id) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);
}
