import { describe, expect, it } from 'vitest';
import { EscStack, escLevels, isTextField, type EscApp } from '../src/logic/escape';

/** A fake app wired as app/escape.ts wires the real one: flags for what is open, and a log of what Escape did. */
function fakeApp(open: Partial<Record<'moving' | 'touring' | 'diff' | 'inside' | 'sel' | 'panel' | 'matrix' | 'view' | 'list', boolean>>) {
  const s = { ...open };
  const log: string[] = [];
  const a: EscApp = {
    moving: () => !!s.moving, cancelMove: () => { s.moving = false; log.push('cancelMove'); },
    touring: () => !!s.touring, tourEscape: () => { s.touring = false; s.view = false; log.push('tour'); },
    diffOpen: () => !!s.diff, closeDiff: () => { s.diff = false; log.push('diff'); },
    inside: () => !!s.inside, leaveInside: () => { s.inside = false; log.push('inside'); },
    selected: () => !!s.sel, deselect: () => { s.sel = false; s.diff = false; log.push('deselect'); },
    // the view's own card is not a level: the panel counts only outside a view
    panelOpen: () => !!s.panel && !s.view, closePanel: () => { s.panel = false; log.push('panel'); },
    matrixOpen: () => !!s.matrix, closeMatrix: () => { s.matrix = false; log.push('matrix'); },
    // "← Mapa": every view leaves and the lists close
    inView: () => !!s.view, leaveView: () => { s.view = false; s.panel = false; s.list = false; log.push('home'); },
    listOpen: () => !!s.list, closeList: () => { s.list = false; log.push('list'); },
  };
  return { a, s, log };
}

/** Press Esc until nothing is left (at most `n` times); the ids of what closed. */
function pressAll(st: EscStack, n = 10): (string | null)[] {
  const out: (string | null)[] = [];
  for (let i = 0; i < n; i++) { const id = st.escape(); out.push(id); if (!id) break; }
  return out;
}

describe('Escape stack', () => {
  it('closes overlays last-in first-out before any level, and skips overlays that are already gone', () => {
    const st = new EscStack();
    const closed: string[] = [];
    let sel = true;
    st.setLevels([{ id: 'card', active: () => sel, close: () => { sel = false; closed.push('card'); } }]);
    st.push('pr-picker', () => { closed.push('pr-picker'); });
    const gone = st.push('dialog', () => false);
    void gone;
    st.push('popover', () => { closed.push('popover'); });
    expect(st.open()).toEqual(['popover', 'dialog', 'pr-picker', 'card']);
    expect(st.escape()).toBe('popover');
    // the dialog was removed from the page by another one: it is skipped, the picker under it closes
    expect(st.escape()).toBe('pr-picker');
    expect(st.escape()).toBe('card');
    expect(st.escape()).toBeNull();
    expect(closed).toEqual(['popover', 'pr-picker', 'card']);
  });

  it('removes a layer that closed by itself', () => {
    const st = new EscStack();
    const off = st.push('help', () => {});
    expect(st.has('help')).toBe(true);
    off();
    expect(st.has('help')).toBe(false);
    expect(st.escape()).toBeNull();
  });

  it('one Esc leaves a view (a PR, a process, the chronicle) for the map, its own card and the list too', () => {
    const f = fakeApp({ view: true, panel: true, list: true });
    const st = new EscStack();
    st.setLevels(escLevels(f.a));
    expect(pressAll(st)).toEqual(['view', null]);
    expect(f.log).toEqual(['home']);
    expect(f.s.list).toBe(false);
  });

  it('in a view a diff, the inside of a building and a card picked over it close first, one press each', () => {
    const f = fakeApp({ diff: true, inside: true, sel: true, view: true, panel: true });
    const st = new EscStack();
    st.setLevels(escLevels(f.a));
    expect(pressAll(st)).toEqual(['diff', 'inside', 'card', 'view', null]);
    expect(f.log).toEqual(['diff', 'inside', 'deselect', 'home']);
  });

  it('a dialog over a view closes before the view', () => {
    const f = fakeApp({ view: true });
    const st = new EscStack();
    st.setLevels(escLevels(f.a));
    let dialog = true;
    st.push('confirm', () => { dialog = false; });
    expect(st.escape()).toBe('confirm');
    expect(dialog).toBe(false);
    expect(f.s.view).toBe(true);
    expect(st.escape()).toBe('view');
  });

  it('the walk: its stop card speaks first and ends the walk in one press', () => {
    const f = fakeApp({ touring: true, view: true });
    const st = new EscStack();
    st.setLevels(escLevels(f.a));
    expect(pressAll(st)).toEqual(['tour', null]);
  });

  it('outside a view: moving, the card, the panel, the matrix, then a list of the left column, then nothing', () => {
    const f = fakeApp({ moving: true, sel: true, panel: true, matrix: true, list: true });
    const st = new EscStack();
    st.setLevels(escLevels(f.a));
    expect(pressAll(st)).toEqual(['move', 'card', 'panel', 'matrix', 'list', null]);
  });

  it('only real text fields keep Escape for themselves', () => {
    expect(isTextField({ tagName: 'INPUT', type: 'search' })).toBe(true);
    expect(isTextField({ tagName: 'INPUT' })).toBe(true);
    expect(isTextField({ tagName: 'TEXTAREA' })).toBe(true);
    expect(isTextField({ tagName: 'INPUT', type: 'checkbox' })).toBe(false);
    expect(isTextField({ tagName: 'BUTTON' })).toBe(false);
    expect(isTextField({ tagName: 'DIV', isContentEditable: true })).toBe(true);
    expect(isTextField(null)).toBe(false);
  });
});
