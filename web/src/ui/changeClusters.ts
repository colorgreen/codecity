// Change badges of a turn for the far view: when many changed buildings of one estate stand close on screen, their
// markers and halos would merge into one blob, so the estate gets ONE badge with the counts in the four change colours
// ("● 3 ● 1 ● 2") instead; zoomed in, the individual markers come back. The tinted buildings stay in both views. The
// badges keep clear of the plan's warning signs (those have priority) and of each other.
import type { Stage } from '../scene/stage';
import { CHANGE_STYLE, SHOWN, type ChangeCluster } from '../logic/changes';
import { TILE_H } from '../scene/levels';

/** An estate smaller than this on screen (px) shows its changes as one badge. */
export const CLUSTER_PX = 240;
/** Markers closer than this on screen (px) would merge: their estate shows one badge. */
export const MERGE_PX = 40;

/** Would any two of these screen points merge? */
export function wouldMerge(pts: { sx: number; sy: number }[], px = MERGE_PX): boolean {
  for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) if (Math.hypot(pts[i].sx - pts[j].sx, pts[i].sy - pts[j].sy) < px) return true;
  return false;
}

/**
 * Are the markers on screen a blob? Only the visible ones count, and only when more than half of them touch another:
 * one pair of neighbours (a file and its test) must not hide the clickable icons of a whole estate close up.
 */
export function crowded(pts: { sx: number; sy: number; visible?: boolean }[], px = MERGE_PX): boolean {
  const vis = pts.filter((p) => p.visible !== false);
  if (vis.length < 2) return false;
  let touching = 0;
  for (let i = 0; i < vis.length; i++) {
    if (vis.some((q, j) => j !== i && Math.hypot(vis[i].sx - q.sx, vis[i].sy - q.sy) < px)) touching++;
  }
  return touching * 2 > vis.length;
}

export interface Box { x0: number; y0: number; x1: number; y1: number }

export class ClusterOverlay {
  el: HTMLDivElement;
  private items: ChangeCluster[] = [];
  private nodes = new Map<string, HTMLButtonElement>();
  private sig = '';
  /** placed badges this frame (for the labels that come after) */
  rects: Box[] = [];
  onPick: ((c: ChangeCluster) => void) | null = null;

  constructor(host: HTMLElement, private stage: Stage) {
    this.el = document.createElement('div');
    this.el.className = 'clusters';
    host.append(this.el);
  }

  set(items: ChangeCluster[]): void {
    const sig = items.map((c) => `${c.areaId}:${SHOWN.map((s) => c.counts[s]).join(',')}`).join('|');
    this.items = items;
    if (sig === this.sig) return;
    this.sig = sig;
    const keep = new Set(items.map((c) => c.areaId));
    for (const [id, n] of this.nodes) if (!keep.has(id)) { n.remove(); this.nodes.delete(id); }
    for (const c of items) {
      let n = this.nodes.get(c.areaId);
      if (!n) {
        n = document.createElement('button');
        n.type = 'button';
        n.className = 'cluster';
        this.el.append(n);
        this.nodes.set(c.areaId, n);
      }
      const parts = SHOWN.filter((s) => c.counts[s]);
      n.innerHTML = parts.map((s) => `<span class="cl-i" style="--ch:${CHANGE_STYLE[s].css}"><i></i>${c.counts[s]}</span>`).join('');
      const label = 'Zmiany w osiedlu: ' + parts.map((s) => `${CHANGE_STYLE[s].plural} ${c.counts[s]}`).join(', ') + ' (przybliż, żeby zobaczyć budynki)';
      n.title = label;
      n.setAttribute('aria-label', label);
      n.onclick = (e) => { e.stopPropagation(); this.onPick?.(c); };
    }
  }

  /**
   * Place the badges of the estates that are small on screen, keeping clear of `avoid` (the warning signs). Returns the
   * paths whose individual markers step back for a badge.
   */
  update(avoid: Box[]): Set<string> {
    const hidden = new Set<string>();
    this.rects = [];
    const placed = [...avoid];
    for (const c of this.items) {
      const n = this.nodes.get(c.areaId);
      if (!n) continue;
      const p = this.stage.project(c.x, TILE_H + 6, c.z);
      const far = p.visible && (this.stage.screenSize(c.rect) < CLUSTER_PX || crowded(c.points.map(([x, z]) => this.stage.project(x, TILE_H + 4, z))));
      n.hidden = !far;
      if (!far) continue;
      for (const path of c.paths) hidden.add(path);
      const w = n.offsetWidth, h = n.offsetHeight;
      let y = p.sy;
      for (let k = 0; k < 6; k++) {
        const hit = placed.find((b) => p.sx - w / 2 < b.x1 && p.sx + w / 2 > b.x0 && y - h / 2 < b.y1 && y + h / 2 > b.y0);
        if (!hit) break;
        y = hit.y1 + h / 2 + 3;
      }
      const box = { x0: p.sx - w / 2, y0: y - h / 2, x1: p.sx + w / 2, y1: y + h / 2 };
      placed.push(box);
      this.rects.push(box);
      n.style.transform = `translate(${p.sx.toFixed(1)}px, ${y.toFixed(1)}px)`;
    }
    return hidden;
  }
}
