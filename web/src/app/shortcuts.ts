// Keyboard shortcuts of the map and the HUD (camera keys live in camera/input.ts).
import type { App } from './app';
import type { Action } from '../types';
import { rankKey } from '../logic/insights';
import { MODE_KEY, otherMode } from '../logic/mode';
import { ASK_KEY } from '../logic/ask';
import { stageOf } from '../logic/review';

const ACTIONS: Record<string, Action> = { '1': 'fix', '2': 'defer', '3': 'accept' };

export function installShortcuts(app: App): void {
  window.addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    // a PR's review keys only while its view is on top (not under the chronicle's or the walk's own keys)
    const turn = app.nav.is('pr') ? app.turnCtl.turn : null;
    if (k === '/') { e.preventDefault(); app.hud.focusSearch(); return; }
    if (k === '?') { app.help.toggle(); return; }
    if (document.querySelector('.modal-back') || app.help.shown) return;
    if (k === 'l') { app.hud.toggleLegend(); return; }
    if (k === ASK_KEY && app.world) { e.preventDefault(); app.ask.open(); return; }
    if (!app.prefab.open && app.world) {
      if (k === 'o' && app.insights.available) { app.tour.toggle(); return; }
      if (k === 'm') { app.matrix.toggle(); return; }
      if (k === 'k' && app.source.chronicle) { app.chronicle.toggle(); return; }
      if (k === MODE_KEY) { app.setMode(otherMode(app.mode)); return; }
    }
    // owner's view: g toggles "Gdzie patrzeć", 1..9 jump to the ranked estates, only while the layer "Jakość kodu" shows
    // them (in a PR's review with a finding selected the digits stay the decision keys)
    const turnKeys = (!!turn && app.sel?.t === 'ev') || !app.layers.quality;
    if (app.insights.available && !app.prefab.open) {
      if (k === 'g') { app.where.toggle(); return; }
      const area = turnKeys ? null : rankKey(app.insights.data, k);
      if (area) { app.jumpToRank(area); return; }
    }
    if (!turn) return;
    // the change card walks the PR's changes in step order: [ and ] go to the previous and next change (not the steps)
    if (app.sel?.t === 'ch' && (k === '[' || k === ']')) { app.changeCtl.step(k === '[' ? -1 : 1); return; }
    // a refactor proposal: P switches "Przed | Po" ([ stays the previous step); in "Po" there are no steps
    if (k === 'p' && turn.after) { void app.turnCtl.toggleView(); return; }
    if (app.turnCtl.view === 'po' && (k === 'n' || k === ']' || k === '[' || k === ' ')) return;
    if (k === 'n' || k === ']') { app.turnCtl.next(); return; }
    if (k === 'p' || k === '[') { app.turnCtl.prev(); return; }
    if (k === 'c') { app.turnCtl.showWhole(); return; }
    // the optional construction replay ("Odtwórz budowę")
    if (k === ' ') { e.preventDefault(); app.turnCtl.toggleAuto(); return; }
    if (stageOf(turn.phase) === 'open' && app.sel?.t === 'ev') {
      if (ACTIONS[k]) { void app.turnCtl.decide(app.sel.id, ACTIONS[k]); return; }
      if (k === '0' || k === 'backspace') { void app.turnCtl.decide(app.sel.id, null); return; }
    }
  });
}
