import { describe, expect, it } from 'vitest';
import { DoubleEsc, EscStack, escLevels, isTextField, LEAVE_TURN_HINT, type EscApp } from '../src/logic/escape';

/** A fake app: flags for what is open, and a log of what Escape did. */
function fakeApp(open: Partial<Record<'moving' | 'touring' | 'diff' | 'inside' | 'sel' | 'panel' | 'matrix' | 'chronicle' | 'turn', boolean>>) {
  const s = { ...open };
  const log: string[] = [];
  let now = 0;
  const a: EscApp = {
    moving: () => !!s.moving, cancelMove: () => { s.moving = false; log.push('cancelMove'); },
    touring: () => !!s.touring, tourEscape: () => { s.touring = false; log.push('tour'); },
    diffOpen: () => !!s.diff, closeDiff: () => { s.diff = false; log.push('diff'); },
    inside: () => !!s.inside, leaveInside: () => { s.inside = false; log.push('inside'); },
    // closing the selection brings the turn's card back (as the app does)
    selected: () => !!s.sel, deselect: () => { s.sel = false; s.diff = false; if (s.turn) s.panel = true; log.push('deselect'); },
    panelOpen: () => !!s.panel, closePanel: () => { s.panel = false; log.push('panel'); },
    matrixOpen: () => !!s.matrix, closeMatrix: () => { s.matrix = false; log.push('matrix'); },
    chronicleOpen: () => !!s.chronicle, closeChronicle: () => { s.chronicle = false; log.push('chronicle'); },
    inTurn: () => !!s.turn, leaveTurn: () => { s.turn = false; s.panel = false; log.push('leaveTurn'); },
    hint: (m) => log.push('hint:' + m),
    now: () => now,
  };
  return { a, s, log, tick: (ms: number) => { now += ms; } };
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

  it('in a turn: diff, then the inside of the building, the card, the turn card, a hint, and a second Esc leaves', () => {
    const f = fakeApp({ diff: true, inside: true, sel: true, turn: true, matrix: false });
    const st = new EscStack();
    const dbl = new DoubleEsc(2000);
    st.setLevels(escLevels(f.a, dbl));
    const ids: (string | null)[] = [];
    for (let i = 0; i < 6; i++) { ids.push(st.escape()); f.tick(300); }
    expect(ids).toEqual(['diff', 'inside', 'card', 'panel', 'turn', 'turn']);
    expect(f.log).toEqual(['diff', 'inside', 'deselect', 'panel', 'hint:' + LEAVE_TURN_HINT, 'leaveTurn']);
    expect(f.s.turn).toBe(false);
    // the plain map: nothing more to close
    expect(st.escape()).toBeNull();
  });

  it('a second Esc after the window only shows the hint again', () => {
    const f = fakeApp({ turn: true });
    const st = new EscStack();
    st.setLevels(escLevels(f.a, new DoubleEsc(2000)));
    st.escape();
    f.tick(2500);
    st.escape();
    expect(f.log).toEqual(['hint:' + LEAVE_TURN_HINT, 'hint:' + LEAVE_TURN_HINT]);
    f.tick(1900);
    st.escape();
    expect(f.log[2]).toBe('leaveTurn');
  });

  it('outside a turn: moving, the walk, the card, the matrix, the chronicle, then nothing', () => {
    const f = fakeApp({ moving: true, touring: true, sel: true, matrix: true, chronicle: true });
    const st = new EscStack();
    st.setLevels(escLevels(f.a, new DoubleEsc()));
    const ids: (string | null)[] = [];
    for (let i = 0; i < 6; i++) ids.push(st.escape());
    expect(ids).toEqual(['move', 'tour', 'card', 'matrix', 'chronicle', null]);
  });

  it('DoubleEsc arms, confirms within the window and can be disarmed', () => {
    const d = new DoubleEsc(2000);
    expect(d.press(0)).toBe('hint');
    expect(d.armed(1999)).toBe(true);
    d.disarm();
    expect(d.press(1000)).toBe('hint');
    expect(d.press(2999)).toBe('go');
    expect(d.press(3000)).toBe('hint');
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
