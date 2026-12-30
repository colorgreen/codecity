// Screen layout, pure: which arrangement of the UI fits the window, and which part of the screen the docked UI leaves
// free for the map (the camera frames its subjects into that part).

/**
 * `desktop`: panels beside the map. `sheet`: phones and tablets in portrait — compact top bar, cards and lists as
 * bottom sheets. `land`: short landscape screens (a phone on its side) — compact top bar, cards as a sheet on the right.
 */
export type Layout = 'desktop' | 'sheet' | 'land';

export const SHEET_MAX_W = 900;
export const LAND_MAX_H = 500;

export function layoutMode(w: number, h: number): Layout {
  if (h <= LAND_MAX_H && w > h) return 'land';
  if (w <= SHEET_MAX_W) return 'sheet';
  return 'desktop';
}

export interface Box { x0: number; y0: number; x1: number; y1: number }

/** Width (px) of a map (its left and right edge in the window) that a card docked over its right side leaves visible. */
export function visibleWidth(left: number, right: number, cardLeft: number | null): number {
  return Math.max(1, (cardLeft === null ? right : Math.min(right, Math.max(left, cardLeft))) - left);
}

/** Distance (px) from a screen edge within which a box counts as docked to it. */
const EDGE = 28;

/**
 * The part of a W×H screen the docked boxes leave free. A box touching the top or bottom edge and spanning at least
 * 30% of the width takes a band off that edge; a box touching the left or right edge and at least 30% of the height
 * high takes a band off that side (wide boxes are read as bands first); a box touching a band already taken counts as
 * touching the edge. Small floating boxes are ignored. The free part
 * never shrinks below 160×120.
 */
export function freeArea(W: number, H: number, boxes: Box[], margin = 8): Box {
  let x0 = 0, y0 = 0, x1 = W, y1 = H;
  // boxes stacked on a docked box (the turn bar under the top bar, a chip row above a sheet) dock to the edge of the
  // part already taken, so several passes run until nothing more docks
  const done = new Set<number>();
  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    boxes.forEach((raw, i) => {
      if (done.has(i)) return;
      const b = { x0: Math.max(0, raw.x0), y0: Math.max(0, raw.y0), x1: Math.min(W, raw.x1), y1: Math.min(H, raw.y1) };
      const w = b.x1 - b.x0, h = b.y1 - b.y0;
      if (w <= 0 || h <= 0) { done.add(i); return; }
      const top = b.y0 <= y0 + EDGE && b.y1 < H * 0.5, bottom = b.y1 >= y1 - EDGE && b.y0 > H * 0.25;
      const left = b.x0 <= x0 + EDGE && b.x1 < W * 0.6, right = b.x1 >= x1 - EDGE && b.x0 > W * 0.4;
      const band = (wide: number) => w >= W * wide && (top || bottom);
      if (band(0.6) || (band(0.3) && !((left || right) && h >= H * 0.3))) {
        if (top) y0 = Math.max(y0, b.y1 + margin);
        else y1 = Math.min(y1, b.y0 - margin);
      } else if (h >= H * 0.3 && (left || right)) {
        if (left) x0 = Math.max(x0, b.x1 + margin);
        else x1 = Math.min(x1, b.x0 - margin);
      } else return;
      done.add(i);
      changed = true;
    });
    if (!changed) break;
  }
  if (y1 - y0 < 120) { const m = (y0 + y1) / 2; y0 = Math.max(0, m - 60); y1 = Math.min(H, y0 + 120); }
  if (x1 - x0 < 160) { const m = (x0 + x1) / 2; x0 = Math.max(0, m - 80); x1 = Math.min(W, x0 + 160); }
  return { x0, y0, x1, y1 };
}

/** Where a released drag of a bottom sheet's handle ends: far enough or fast enough down closes it. */
export function sheetRelease(dy: number, velocity: number, height: number): 'close' | 'stay' {
  if (dy > Math.min(120, height * 0.3)) return 'close';
  if (velocity > 0.6 && dy > 24) return 'close';
  return 'stay';
}

/** A horizontal swipe on a card: next (to the left), back (to the right), or nothing (too short, too vertical, or a slow drag of several seconds). */
export function swipeOf(dx: number, dy: number, ms: number): 'next' | 'back' | null {
  if (Math.abs(dx) < 56 || Math.abs(dx) < Math.abs(dy) * 1.6 || ms > 3000) return null;
  return dx < 0 ? 'next' : 'back';
}
