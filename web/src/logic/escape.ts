// One Escape stack for the whole app: Esc closes the topmost thing; in a view (a PR, a process...) one press with
// nothing on top of it does what "← Mapa" does. Two sources feed it: overlays that open and close on their own
// (popovers, menus, dialogs, the search field) push a layer while they are open and are closed last-in first-out; the
// levels of the app state (the walk, the diff of a change card, the inside of a building, the card, the side tools,
// the view, the list) are checked after them in a fixed order. Pure (no DOM): the app wires the keyboard to `escape()`.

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
  /** the walk ("Obchód") speaks: its stop card is up (the card it opened closes first, then the walk ends) */
  touring(): boolean; tourEscape(): void;
  /** the diff of the open change card */
  diffOpen(): boolean; closeDiff(): void;
  /** the inside of a building (prefab view) */
  inside(): boolean; leaveInside(): void;
  /** a selection with its card (in a view: a card opened over the view's own card) */
  selected(): boolean; deselect(): void;
  /** the side panel with a card of no view */
  panelOpen(): boolean; closePanel(): void;
  matrixOpen(): boolean; closeMatrix(): void;
  /** a view takes over the map (a PR, a process, the walk looking around, the chronicle): "← Mapa" */
  inView(): boolean; leaveView(): void;
  /** a list in the left column (processes, pull requests) */
  listOpen(): boolean; closeList(): void;
}

/**
 * The levels of the app, top first: moving an estate, the walk's stop card, the diff of a change card, the inside of a
 * building, a card over the view (selection), a side panel, the matrix, then the view itself: one Esc there does what
 * "← Mapa" does (the map comes back as it was). Last a list of the left column gives way to "Gdzie patrzeć".
 */
export function escLevels(a: EscApp): EscLevel[] {
  return [
    { id: 'move', active: () => a.moving(), close: () => a.cancelMove() },
    { id: 'tour', active: () => a.touring(), close: () => a.tourEscape() },
    { id: 'diff', active: () => a.diffOpen(), close: () => a.closeDiff() },
    { id: 'inside', active: () => a.inside(), close: () => a.leaveInside() },
    { id: 'card', active: () => a.selected(), close: () => a.deselect() },
    { id: 'panel', active: () => a.panelOpen(), close: () => a.closePanel() },
    { id: 'matrix', active: () => a.matrixOpen(), close: () => a.closeMatrix() },
    { id: 'view', active: () => a.inView(), close: () => a.leaveView() },
    { id: 'list', active: () => a.listOpen(), close: () => a.closeList() },
  ];
}
