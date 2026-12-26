// Open popovers (legend, camera settings): Escape and a click outside close them.
interface Open { el: HTMLElement; anchor: HTMLElement | null; close(): void }

const open = new Set<Open>();
let installed = false;

function install(): void {
  if (installed) return;
  installed = true;
  // capture phase: the click that closes a popover may still go on to the map
  document.addEventListener('pointerdown', (e) => {
    const t = e.target as Node;
    for (const p of [...open]) if (!p.el.contains(t) && !p.anchor?.contains(t)) { open.delete(p); p.close(); }
  }, true);
  // Escape closes popovers even when focus is on one of their checkboxes (camera keys ignore form fields)
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && closePopovers()) { e.stopPropagation(); e.preventDefault(); }
  }, true);
}

/** Register an open popover; returns a function to call when it closes on its own. */
export function trackPopover(el: HTMLElement, anchor: HTMLElement | null, close: () => void): () => void {
  install();
  const entry = { el, anchor, close };
  open.add(entry);
  return () => { open.delete(entry); };
}

/** Close every open popover; true when something was closed (so Escape does nothing else). */
export function closePopovers(): boolean {
  if (!open.size) return false;
  for (const p of [...open]) { open.delete(p); p.close(); }
  return true;
}
