// Small map signs over the 3D scene, a constant size on screen: the owner's flow rules (a seal on an allowed flow, a
// barrier across a forbidden one), the chronicle's repeat-work and trouble marks on estates, and the agent's
// observations on their buildings. Each sign has a shape and an icon, not only a colour.
import type { Stage } from '../scene/stage';
import { icon } from './icons';
import { escapeHtml } from './bubbles';

export interface Sign {
  id: string; x: number; y: number; z: number;
  /** CSS modifier: seal, barrier, repeat, trouble, agent */
  kind: string; icon: string; title: string;
  /** short text next to the icon */
  text?: string;
  /** a click selects (null = not clickable) */
  onPick?: (() => void) | null;
  /** direction of travel on the ground: the sign turns to lie across it (a barrier across its flow) */
  along?: [number, number];
}

export class SignOverlay {
  el: HTMLDivElement;
  private items: Sign[] = [];
  private nodes = new Map<string, HTMLElement>();
  private sig = '';

  constructor(host: HTMLElement, private stage: Stage) {
    this.el = document.createElement('div');
    this.el.className = 'signs';
    host.append(this.el);
  }

  set(items: Sign[]): void {
    const sig = items.map((s) => `${s.id}|${s.kind}|${s.text ?? ''}|${s.x.toFixed(1)},${s.z.toFixed(1)}`).join(';');
    this.items = items;
    if (sig !== this.sig) {
      this.sig = sig;
      const keep = new Set(items.map((s) => s.id));
      for (const [id, n] of this.nodes) if (!keep.has(id)) { n.remove(); this.nodes.delete(id); }
      for (const s of items) {
        let n = this.nodes.get(s.id);
        if (!n) {
          n = document.createElement(s.onPick ? 'button' : 'span');
          if (s.onPick) (n as HTMLButtonElement).type = 'button';
          this.el.append(n);
          this.nodes.set(s.id, n);
        }
        n.className = 'sign sg-' + s.kind + (s.onPick ? ' pick' : '');
        n.title = s.title;
        n.setAttribute('aria-label', s.title);
        n.innerHTML = `<span class="sg-ico">${icon(s.icon)}</span>${s.text ? `<span class="sg-t">${escapeHtml(s.text)}</span>` : ''}`;
        n.onclick = s.onPick ? (e) => { e.stopPropagation(); s.onPick!(); } : null;
      }
    }
    this.update();
  }

  update(): void {
    // signs with text (the warnings of a PR's plan) step aside when they would cover each other
    const placed: { x0: number; y0: number; x1: number; y1: number }[] = [];
    for (const s of this.items) {
      const n = this.nodes.get(s.id);
      if (!n) continue;
      const p = this.stage.project(s.x, s.y, s.z);
      n.hidden = !p.visible;
      if (!p.visible) continue;
      if (s.text && !s.along) {
        const w = n.offsetWidth, hgt = n.offsetHeight, W = this.el.clientWidth;
        // a long sign near the edge stays on screen (its text is the point)
        if (W > w + 8) p.sx = Math.min(W - w / 2 - 4, Math.max(w / 2 + 4, p.sx));
        let y = p.sy;
        for (let k = 0; k < 6; k++) {
          const hit = placed.find((b) => p.sx - w / 2 < b.x1 && p.sx + w / 2 > b.x0 && y - hgt / 2 < b.y1 && y + hgt / 2 > b.y0);
          if (!hit) break;
          y = hit.y1 + hgt / 2 + 3;
        }
        placed.push({ x0: p.sx - w / 2, y0: y - hgt / 2, x1: p.sx + w / 2, y1: y + hgt / 2 });
        p.sy = y;
      }
      let rot = '';
      if (s.along) {
        const q = this.stage.project(s.x + s.along[0] * 4, s.y, s.z + s.along[1] * 4);
        // the bar lies across the band: perpendicular to its direction on screen
        rot = ` rotate(${(Math.atan2(q.sy - p.sy, q.sx - p.sx) + Math.PI / 2).toFixed(3)}rad)`;
      }
      n.style.transform = `translate(${p.sx.toFixed(1)}px, ${p.sy.toFixed(1)}px)${rot}`;
    }
  }
}

/** Midpoint (by length) of a polyline and the direction there. */
export function midpoint(points: [number, number][]): { x: number; z: number; dx: number; dz: number } | null {
  if (!points.length) return null;
  if (points.length === 1) return { x: points[0][0], z: points[0][1], dx: 1, dz: 0 };
  const seg = points.slice(1).map((q, i) => Math.hypot(q[0] - points[i][0], q[1] - points[i][1]));
  let left = seg.reduce((a, b) => a + b, 0) / 2;
  for (let i = 0; i < seg.length; i++) {
    if (seg[i] >= left && seg[i] > 0) {
      const f = left / seg[i], a = points[i], b = points[i + 1];
      return { x: a[0] + (b[0] - a[0]) * f, z: a[1] + (b[1] - a[1]) * f, dx: (b[0] - a[0]) / seg[i], dz: (b[1] - a[1]) / seg[i] };
    }
    left -= seg[i];
  }
  const a = points[points.length - 2], b = points[points.length - 1];
  return { x: b[0], z: b[1], dx: b[0] - a[0], dz: b[1] - a[1] };
}
