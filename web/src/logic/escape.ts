// One Escape stack for the whole app, as in a game: Esc closes the topmost thing and repeated Esc ends at the plain
// map. Two sources feed it: overlays that open and close on their own (popovers, menus, dialogs, the search field)
// push a layer while they are open and are closed last-in first-out; the levels of the app state (the walk, the
// diff of a change card, the inside of a building, the card, the side tools, the turn) are checked after them in a
// fixed order. Pure (no DOM): the app wires the keyboard to `escape()`.

export interface EscLayer {
  id: string;
  /** close it; return false when it had nothing to close after all (the next one is tried) */
  close(): boolean | void;
}

export interface EscLevel {
  id: string;
  /** whether this level is open now */
  active(): boolean;
  close(): void;
}

export class EscStack {
  private layers: EscLayer[] = [];
  private levels: EscLevel[] = [];

  /** An overlay opened: it is the top of the stack until it closes. Returns the function that removes it. */
  push(id: string, close: () => boolean | void): () => void {
    const layer: EscLayer = { id, close };
    this.layers.push(layer);
    return () => { const i = this.layers.indexOf(layer); if (i >= 0) this.layers.splice(i, 1); };
  }

  /** The levels of the app, top first (replaces the previous list). */
  setLevels(levels: EscLevel[]): void { this.levels = levels; }

  /** Whether an overlay of this id is open. */
  has(id: string): boolean { return this.layers.some((l) => l.id === id); }
  get depth(): number { return this.layers.length; }

  /** Ids of everything open now, top first (for tests and the help). */
  open(): string[] {
    return [...this.layers.map((l) => l.id).reverse(), ...this.levels.filter((l) => l.active()).map((l) => l.id)];
  }

  /** One Escape: close the topmost open thing. Returns its id, or null when nothing was open. */
  escape(): string | null {
    while (this.layers.length) {
      const top = this.layers.pop()!;
      if (top.close() !== false) return top.id;
    }
    for (const l of this.levels) if (l.active()) { l.close(); return l.id; }
    return null;
  }
}

/**
 * A step that needs Escape twice: the first press only arms it (the caller shows a hint), a second press within
 * `windowMs` confirms. Anything else in between (`disarm`) starts over.
 */
export class DoubleEsc {
  private armedAt = -Infinity;
  constructor(public windowMs = 2000) {}
  press(now: number): 'hint' | 'go' {
    if (now - this.armedAt <= this.windowMs) { this.armedAt = -Infinity; return 'go'; }
    this.armedAt = now;
    return 'hint';
  }
  disarm(): void { this.armedAt = -Infinity; }
  armed(now: number): boolean { return now - this.armedAt <= this.windowMs; }
}

/** The app's one stack (UI modules push their overlays here). */
export const escStack = new EscStack();

/** A text field takes Escape for itself only when it is a real text input (checkboxes and buttons do not). */
export function isTextField(t: { tagName?: string; type?: string; isContentEditable?: boolean } | null): boolean {
  if (!t || !t.tagName) return false;
  if (t.isContentEditable) return true;
  if (t.tagName === 'TEXTAREA') return true;
  if (t.tagName !== 'INPUT') return false;
  return !['checkbox', 'radio', 'button', 'submit', 'range', 'color', 'reset', 'file', 'image'].includes((t.type || 'text').toLowerCase());
}

/** What the Escape levels need from the app (the app implements it; tests fake it). */
export interface EscApp {
  /** an estate is being moved by hand */
  moving(): boolean; cancelMove(): void;
  /** the walk ("Obchód") speaks */
  touring(): boolean; tourEscape(): void;
  /** the diff of the open change card */
  diffOpen(): boolean; closeDiff(): void;
  /** the inside of a building (prefab view) */
  inside(): boolean; leaveInside(): void;
  /** a selection with its card */
  selected(): boolean; deselect(): void;
  /** the side panel (the turn's card, or a card without a selection) */
  panelOpen(): boolean; closePanel(): void;
  matrixOpen(): boolean; closeMatrix(): void;
  chronicleOpen(): boolean; closeChronicle(): void;
  /** a PR turn is open */
  inTurn(): boolean; leaveTurn(): void;
  hint(msg: string): void;
  now(): number;
}

export const LEAVE_TURN_HINT = 'Esc jeszcze raz: zakończ przegląd PR';

/**
 * The levels of the app, top first: moving an estate, the walk, the diff of a change card, the inside of a building,
 * the card (selection), the side panel, the matrix, the chronicle and last the turn. Leaving a turn would lose its
 * context, so the last Escape only shows a hint and a second one within `dbl.windowMs` leaves it.
 */
export function escLevels(a: EscApp, dbl: DoubleEsc): EscLevel[] {
  return [
    { id: 'move', active: () => a.moving(), close: () => a.cancelMove() },
    { id: 'tour', active: () => a.touring(), close: () => a.tourEscape() },
    { id: 'diff', active: () => a.diffOpen(), close: () => a.closeDiff() },
    { id: 'inside', active: () => a.inside(), close: () => a.leaveInside() },
    { id: 'card', active: () => a.selected(), close: () => a.deselect() },
    { id: 'panel', active: () => a.panelOpen(), close: () => a.closePanel() },
    { id: 'matrix', active: () => a.matrixOpen(), close: () => a.closeMatrix() },
    { id: 'chronicle', active: () => a.chronicleOpen(), close: () => a.closeChronicle() },
    { id: 'turn', active: () => a.inTurn(), close: () => { if (dbl.press(a.now()) === 'go') a.leaveTurn(); else a.hint(LEAVE_TURN_HINT); } },
  ];
}
