// Keyboard shortcuts of the game and the HUD (camera keys live in camera/input.ts).
import type { App } from './app';
import type { Action } from '../types';

const ACTIONS: Record<string, Action> = { '1': 'fix', '2': 'defer', '3': 'accept' };

export function installShortcuts(app: App): void {
  window.addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    const turn = app.turnCtl.turn;
    if (k === '/') { e.preventDefault(); app.hud.focusSearch(); return; }
    if (k === '?') { app.hud.toggleLegend(); return; }
    if (!turn) return;
    if (k === 'n' || k === ']') { app.turnCtl.next(); return; }
    if (k === 'p' || k === '[') { app.turnCtl.prev(); return; }
    if (turn.phase === 'build' && k === ' ') { e.preventDefault(); app.turnCtl.toggleAuto(); return; }
    if (turn.phase === 'inspect' && app.sel?.t === 'ev') {
      if (ACTIONS[k]) { void app.turnCtl.decide(app.sel.id, ACTIONS[k]); return; }
      if (k === '0' || k === 'backspace') { void app.turnCtl.decide(app.sel.id, null); return; }
    }
  });
}
