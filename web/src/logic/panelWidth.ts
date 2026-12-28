// Width of the right panel on wide screens: by default about 30% of the window (480..720 px); the owner can drag its
// left edge (360 px up to 60% of the window), and the width he chose is remembered. Pure: storage is injected.

export const PANEL_MIN = 360;
export const PANEL_DEFAULT_MIN = 480;
export const PANEL_DEFAULT_MAX = 720;
export const PANEL_MAX_SHARE = 0.6;
export const PANEL_KEY = 'codecity:panel-w';

/** The width a dragged or stored value may take in a window `vw` wide. */
export function clampPanelW(w: number, vw: number): number {
  const max = Math.max(PANEL_MIN, Math.floor(vw * PANEL_MAX_SHARE));
  return Math.round(Math.min(max, Math.max(PANEL_MIN, w)));
}

/** The default: 30% of the window, 480..720, and never past the drag limits. */
export function defaultPanelW(vw: number): number {
  return clampPanelW(Math.min(PANEL_DEFAULT_MAX, Math.max(PANEL_DEFAULT_MIN, Math.round(vw * 0.3))), vw);
}

interface Store { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void }

/** The stored width (null when none, or not a number). */
export function storedPanelW(store: Store | null): number | null {
  try {
    const v = store?.getItem(PANEL_KEY);
    const n = v ? Number(v) : NaN;
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch { return null; }
}

/** The width to use now: the stored one (clamped to this window), else the default. */
export function panelWidth(store: Store | null, vw: number): number {
  const s = storedPanelW(store);
  return s === null ? defaultPanelW(vw) : clampPanelW(s, vw);
}

/** Remember a width the owner dragged to (null forgets it: back to the default). */
export function savePanelW(store: Store | null, w: number | null): void {
  try {
    if (w === null) store?.removeItem(PANEL_KEY);
    else store?.setItem(PANEL_KEY, String(Math.round(w)));
  } catch { /* private mode */ }
}

/** The width while dragging the left edge: the panel's right edge stays, the pointer is the new left edge. */
export function dragPanelW(rightEdge: number, pointerX: number, vw: number): number {
  return clampPanelW(rightEdge - pointerX, vw);
}
