// Open popovers (legend, camera settings, the "⋯" menu, lists of markers): a click outside closes them, and each one
// is a layer of the Escape stack (logic/escape.ts) while it is open, so Esc closes the topmost first.
import { escStack } from '../logic/escape';

interface Open { el: HTMLElement; anchor: HTMLElement | null; close(): void; unEsc: () => void }

const open = new Set<Open>();
let installed = false;

function install(): void {
  if (installed) return;
  installed = true;
  // capture phase: the click that closes a popover may still go on to the map
  document.addEventListener('pointerdown', (e) => {
    const t = e.target as Node;
    for (const p of [...open]) if (!p.el.contains(t) && !p.anchor?.contains(t)) { drop(p); p.close(); }
  }, true);
}

function drop(p: Open): void { open.delete(p); p.unEsc(); }

/** Register an open popover; returns a function to call when it closes on its own. */
export function trackPopover(el: HTMLElement, anchor: HTMLElement | null, close: () => void): () => void {
  install();
  const entry: Open = { el, anchor, close, unEsc: () => {} };
  entry.unEsc = escStack.push('popover', () => { open.delete(entry); close(); });
  open.add(entry);
  return () => drop(entry);
}

/** Close every open popover; true when something was closed. */
export function closePopovers(): boolean {
  if (!open.size) return false;
  for (const p of [...open]) { drop(p); p.close(); }
  return true;
}
