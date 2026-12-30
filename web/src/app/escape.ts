// The keyboard side of the Escape stack (logic/escape.ts): one capture listener for the whole app. Overlays push
// their own layers; the app's levels are wired here. One press leaves a view (process, PR, walk, chronicle) for the
// map as it was, unless a dialog, a source view or a diff is on top of it: that one closes first.
import type { App } from './app';
import { escLevels, escStack, isTextField } from '../logic/escape';

export function installEscape(app: App): void {
  escStack.setLevels(escLevels({
    moving: () => app.move.active, cancelMove: () => app.move.cancel(),
    touring: () => app.tour.escOpen, tourEscape: () => app.tour.escape(),
    diffOpen: () => app.sel?.t === 'ch' && app.changeCtl.diffOpen(app.sel.id),
    closeDiff: () => { if (app.sel?.t === 'ch') app.changeCtl.toggleDiff(app.sel.id); },
    inside: () => app.prefab.open, leaveInside: () => app.prefab.exit(),
    // a card picked over a view closes first; the view's own card is not a level (one Esc leaves the view)
    selected: () => !!app.sel, deselect: () => app.deselect(),
    panelOpen: () => app.panel.isOpen && !app.nav.active, closePanel: () => app.closePanel(),
    matrixOpen: () => app.matrix.open && !app.matrix.min, closeMatrix: () => app.matrix.close(),
    inView: () => app.nav.active, leaveView: () => app.nav.home(),
    listOpen: () => !!app.side.current, closeList: () => app.side.close(),
  }));
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target as HTMLElement | null;
    // a text field that is not a layer of its own just gives the focus back to the map
    if (!escStack.depth && isTextField(t as HTMLInputElement | null)) { t!.blur(); e.preventDefault(); e.stopImmediatePropagation(); return; }
    const id = escStack.escape();
    if (id) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);
}
