// Small map signs over the 3D scene, a constant size on screen: the owner's flow rules (a seal on an allowed flow, a
// barrier across a forbidden one), the chronicle's repeat-work and trouble marks on estates, the agent's observations on
// their buildings, and a PR's plan changes. Each sign has a shape and an icon, not only a colour.
//
// Text signs (a PR's warnings) stand beside what they name where there is room (off the estates in `clear`, with a thin
// leader to their place), and step aside for each other. Signs of one group (the endpoint changes of one bridge, the
// resource uses close together) collapse into ONE badge with the counts in the change colours when they would crowd:
// a group with a rectangle while that rectangle is small on screen, a group without one wherever two of its signs come
// closer than `MERGE_PX`. Zoomed in, the individual signs come back.
import type { Stage } from '../scene/stage';
import type { Rect } from '../types';
import { CHANGE_STYLE, SHOWN, type ShownStatus } from '../logic/changes';
import { TILE_H } from '../scene/levels';
import { icon } from './icons';
import { escapeHtml } from './bubbles';
import { CLUSTER_PX, MERGE_PX, type Box } from './changeClusters';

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
  /** placed first when signs would cover each other (a broken rule 3, a warning 2, the rest 0) */
  priority?: number;
  /** a text sign stands off these ground rectangles (the estates with their buildings) when there is room beside them */
  clear?: Rect[];
  /** the group it collapses into (see `SignGroup`) */
  group?: string;
  /** its change colour in a collapsed group's counts */
  status?: ShownStatus;
  /** an arrow next to the text, turned on screen to this ground direction (the way the data travels) */
  arrow?: [number, number];
  /** the arrow stands before the text ("← odpowiedzi"), else after it ("żądania →") */
  arrowFirst?: boolean;
}

/** Signs that collapse into one badge when they would crowd. */
export interface SignGroup {
  id: string;
  /** the badge's icon (a gate for endpoints, a house for resource uses) */
  icon: string;
  /** what the badge stands for, for its title ("Furtki na moście …") */
  label: string;
  /** collapse while this ground rectangle is smaller than `CLUSTER_PX` on screen; null: wherever two signs come closer than `MERGE_PX` */
  rect: Rect | null;
}

const OFF = 7;

/** Groups of points closer than `px` (single linkage); only groups of two or more. */
export function nearGroups<T extends { sx: number; sy: number }>(pts: T[], px = MERGE_PX): T[][] {
  const parent = pts.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) {
    if (Math.hypot(pts[i].sx - pts[j].sx, pts[i].sy - pts[j].sy) < px) parent[find(i)] = find(j);
  }
  const by = new Map<number, T[]>();
  pts.forEach((p, i) => { const r = find(i); const l = by.get(r); if (l) l.push(p); else by.set(r, [p]); });
  return [...by.values()].filter((g) => g.length >= 2);
}

const overlaps = (a: Box, b: Box) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;

/**
 * Where a text sign of size w×h goes: its own place first, else beside the rectangles to keep clear of (left, right,
 * above, below, the nearest first, no farther than `reach`), each stepping down past the signs already placed; a place
 * counts only when it stays on screen and off those rectangles. Without such a place: its own place, stepping down.
 */
export function placeBeside(at: { sx: number; sy: number }, w: number, h: number, clear: Box[], placed: Box[], screen: Box, reach = Infinity): { sx: number; sy: number } {
  const box = (sx: number, sy: number): Box => ({ x0: sx - w / 2, y0: sy - h / 2, x1: sx + w / 2, y1: sy + h / 2 });
  const step = (sx: number, sy: number): number => {
    let y = sy;
    for (let k = 0; k < 6; k++) {
      const hit = placed.find((b) => overlaps(box(sx, y), b));
      if (!hit) break;
      y = hit.y1 + h / 2 + 3;
    }
    return y;
  };
  const inside = (b: Box) => b.x0 >= screen.x0 && b.x1 <= screen.x1 && b.y0 >= screen.y0 && b.y1 <= screen.y1;
  const free = (b: Box) => inside(b) && !clear.some((c) => overlaps(b, c)) && !placed.some((p) => overlaps(b, p));
  const cands: [number, number][] = [];
  for (const c of clear) {
    const sy = Math.min(c.y1 - h / 2, Math.max(c.y0 + h / 2, at.sy)), sx = Math.min(c.x1, Math.max(c.x0, at.sx));
    cands.push([c.x1 + w / 2 + OFF, sy], [c.x0 - w / 2 - OFF, sy], [sx, c.y0 - h / 2 - OFF], [sx, c.y1 + h / 2 + OFF]);
  }
  const far = (q: [number, number]) => Math.hypot(q[0] - at.sx, q[1] - at.sy);
  cands.sort((a, b) => far(a) - far(b));
  for (const [sx, sy] of [[at.sx, at.sy] as [number, number], ...cands.filter((q) => far(q) <= reach)]) {
    const y = step(sx, sy);
    if (free(box(sx, y))) return { sx, sy: y };
  }
  return { sx: at.sx, sy: step(at.sx, at.sy) };
}

export class SignOverlay {
  el: HTMLDivElement;
  private svg: SVGSVGElement;
  private items: Sign[] = [];
  private groups = new Map<string, SignGroup>();
  private nodes = new Map<string, HTMLElement>();
  private groupNodes = new Map<string, HTMLButtonElement>();
  private sig = '';
  /** boxes of the text signs and group badges placed this frame (the change badges keep clear of them) */
  rects: Box[] = [];
  /** a collapsed group was picked: fly to its signs (a ground box x0, z0, x1, z1) */
  onGroupPick: ((box: [number, number, number, number]) => void) | null = null;

  constructor(host: HTMLElement, private stage: Stage) {
    this.el = document.createElement('div');
    this.el.className = 'signs';
    this.svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.svg.setAttribute('class', 'sg-leaders');
    this.el.append(this.svg);
    host.append(this.el);
  }

  set(items: Sign[], groups: SignGroup[] = []): void {
    const sig = items.map((s) => `${s.id}|${s.kind}|${s.text ?? ''}|${s.group ?? ''}|${s.arrowFirst ?? ''}|${s.x.toFixed(1)},${s.z.toFixed(1)}`).join(';');
    // the strongest signs are placed first, so the others step aside for them
    this.items = [...items].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
    this.groups = new Map(groups.map((g) => [g.id, g]));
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
        const arr = s.arrow ? '<span class="sg-arr" aria-hidden="true">→</span>' : '';
        n.innerHTML = s.arrow ? (s.arrowFirst ? arr : '') + `<span class="sg-t">${escapeHtml(s.text ?? '')}</span>` + (s.arrowFirst ? '' : arr)
          : `<span class="sg-ico">${icon(s.icon)}</span>${s.text ? `<span class="sg-t">${escapeHtml(s.text)}</span>` : ''}`;
        n.onclick = s.onPick ? (e) => { e.stopPropagation(); s.onPick!(); } : null;
      }
    }
    this.update();
  }

  /** The screen box of a ground rectangle with what stands on it (buildings up to a few metres). */
  private screenBox(r: Rect): Box {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, z] of [[r.x, r.z], [r.x + r.w, r.z], [r.x, r.z + r.d], [r.x + r.w, r.z + r.d]]) {
      for (const y of [0, TILE_H + 5]) {
        const p = this.stage.project(x, y, z);
        x0 = Math.min(x0, p.sx); y0 = Math.min(y0, p.sy); x1 = Math.max(x1, p.sx); y1 = Math.max(y1, p.sy);
      }
    }
    return { x0, y0, x1, y1 };
  }

  /** The part of the scene not under the side panel or the top bar. */
  private screen(): Box {
    const W = this.el.clientWidth, H = this.el.clientHeight, host = this.el.getBoundingClientRect();
    let x1 = W - 4;
    const panel = document.querySelector<HTMLElement>('aside.panel:not([hidden])');
    if (panel && !document.body.classList.contains('compact')) {
      const r = panel.getBoundingClientRect();
      if (r.width && r.left - host.left > W / 2) x1 = Math.min(x1, r.left - host.left - 6);
    }
    return { x0: 4, y0: 64, x1, y1: H - 4 };
  }

  /** The signs that collapse this frame, by group badge key. */
  private collapsed(pos: Map<string, { sx: number; sy: number; visible: boolean }>): Map<string, { g: SignGroup; members: Sign[] }> {
    const out = new Map<string, { g: SignGroup; members: Sign[] }>();
    const by = new Map<string, Sign[]>();
    for (const s of this.items) if (s.group && this.groups.has(s.group) && pos.get(s.id)?.visible) { const l = by.get(s.group); if (l) l.push(s); else by.set(s.group, [s]); }
    for (const [gid, members] of by) {
      if (members.length < 2) continue;
      const g = this.groups.get(gid)!;
      if (g.rect) { if (this.stage.screenSize(g.rect) < CLUSTER_PX) out.set(gid, { g, members }); continue; }
      for (const near of nearGroups(members.map((s) => ({ s, ...pos.get(s.id)! })))) out.set(`${gid}|${near[0].s.id}`, { g, members: near.map((n) => n.s) });
    }
    return out;
  }

  private groupNode(key: string, g: SignGroup, members: Sign[]): HTMLButtonElement {
    let n = this.groupNodes.get(key);
    if (!n) {
      n = document.createElement('button');
      n.type = 'button';
      n.className = 'sign sg-grp pick';
      this.el.append(n);
      this.groupNodes.set(key, n);
    }
    const counts = new Map<ShownStatus, number>();
    for (const s of members) if (s.status) counts.set(s.status, (counts.get(s.status) ?? 0) + 1);
    const parts = SHOWN.filter((s) => counts.get(s));
    const html = `<span class="sg-ico">${icon(g.icon)}</span>` + parts.map((s) => `<span class="cl-i" style="--ch:${CHANGE_STYLE[s].css}"><i></i>${counts.get(s)}</span>`).join('');
    if (n.innerHTML !== html) n.innerHTML = html;
    const label = `${g.label}: ` + parts.map((s) => `${CHANGE_STYLE[s].plural} ${counts.get(s)}`).join(', ') + ' (przybliż, żeby zobaczyć każdą)';
    n.title = label;
    n.setAttribute('aria-label', label);
    n.onclick = (e) => {
      e.stopPropagation();
      const xs = members.map((s) => s.x), zs = members.map((s) => s.z), r = g.rect;
      const box: [number, number, number, number] = r ? [r.x, r.z, r.x + r.w, r.z + r.d] : [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)];
      this.onGroupPick?.(box);
    };
    return n;
  }

  update(): void {
    const placed: Box[] = this.rects = [];
    const pos = new Map<string, { sx: number; sy: number; visible: boolean }>();
    for (const s of this.items) { const p = this.stage.project(s.x, s.y, s.z); pos.set(s.id, { sx: p.sx, sy: p.sy, visible: p.visible }); }
    const groups = this.collapsed(pos);
    const hidden = new Set<string>();
    for (const { members } of groups.values()) for (const s of members) hidden.add(s.id);
    const screen = this.items.some((s) => s.text && s.clear?.length) ? this.screen() : null;
    const boxes = new Map<Rect, Box>();
    const boxOf = (r: Rect) => { let b = boxes.get(r); if (!b) { b = this.screenBox(r); boxes.set(r, b); } return b; };
    // a pill moves at most this far from its place (its leader stays short)
    const reach = document.body.classList.contains('compact') ? 140 : 280;
    let lines = '';
    const placeText = (n: HTMLElement, at: { sx: number; sy: number }, clear: Rect[] | undefined): { sx: number; sy: number } => {
      const w = n.offsetWidth, hgt = n.offsetHeight, W = this.el.clientWidth;
      // a long sign near the edge stays on screen (its text is the point)
      const a = { sx: W > w + 8 ? Math.min(W - w / 2 - 4, Math.max(w / 2 + 4, at.sx)) : at.sx, sy: at.sy };
      const q = placeBeside(a, w, hgt, clear?.length && screen ? clear.map(boxOf) : [], placed, screen ?? { x0: -1e9, y0: -1e9, x1: 1e9, y1: 1e9 }, reach);
      placed.push({ x0: q.sx - w / 2, y0: q.sy - hgt / 2, x1: q.sx + w / 2, y1: q.sy + hgt / 2 });
      return q;
    };
    let groupsPlaced = false;
    const placeGroups = () => {
      groupsPlaced = true;
      for (const [key, { g, members }] of groups) {
        const n = this.groupNode(key, g, members);
        n.hidden = false;
        const ps = members.map((s) => pos.get(s.id)!);
        const q = placeText(n, { sx: ps.reduce((t, p) => t + p.sx, 0) / ps.length, sy: ps.reduce((t, p) => t + p.sy, 0) / ps.length }, undefined);
        n.style.transform = `translate(${q.sx.toFixed(1)}px, ${q.sy.toFixed(1)}px)`;
      }
    };
    for (const [key, n] of this.groupNodes) if (!groups.has(key)) { n.remove(); this.groupNodes.delete(key); }
    for (const s of this.items) {
      // the warnings first, then the group badges, then the rest
      if (!groupsPlaced && (s.priority ?? 0) < 1) placeGroups();
      const n = this.nodes.get(s.id);
      if (!n) continue;
      const p = pos.get(s.id)!;
      n.hidden = !p.visible || hidden.has(s.id);
      if (n.hidden) continue;
      let at = { sx: p.sx, sy: p.sy };
      if (s.text && !s.along) {
        at = placeText(n, at, s.clear);
        // moved off its place: a thin leader back to it
        if (Math.hypot(at.sx - p.sx, at.sy - p.sy) > 18) {
          const b = placed[placed.length - 1];
          const ex = Math.min(b.x1, Math.max(b.x0, p.sx)), ey = Math.min(b.y1, Math.max(b.y0, p.sy));
          lines += `<line x1="${p.sx.toFixed(1)}" y1="${p.sy.toFixed(1)}" x2="${ex.toFixed(1)}" y2="${ey.toFixed(1)}"/><circle cx="${p.sx.toFixed(1)}" cy="${p.sy.toFixed(1)}" r="3"/>`;
        }
      }
      if (s.arrow) {
        const q = this.stage.project(s.x + s.arrow[0] * 4, s.y, s.z + s.arrow[1] * 4);
        n.style.setProperty('--arr', `${Math.atan2(q.sy - p.sy, q.sx - p.sx).toFixed(3)}rad`);
      }
      let rot = '';
      if (s.along) {
        const q = this.stage.project(s.x + s.along[0] * 4, s.y, s.z + s.along[1] * 4);
        // the bar lies across the band: perpendicular to its direction on screen
        rot = ` rotate(${(Math.atan2(q.sy - p.sy, q.sx - p.sx) + Math.PI / 2).toFixed(3)}rad)`;
      }
      n.style.transform = `translate(${at.sx.toFixed(1)}px, ${at.sy.toFixed(1)}px)${rot}`;
    }
    if (!groupsPlaced) placeGroups();
    if (this.svg.innerHTML !== lines) this.svg.innerHTML = lines;
  }
}

/** Midpoint (by length) of a polyline and the direction there. */
export function midpoint(points: [number, number][]): { x: number; z: number; dx: number; dz: number } | null {
  return pointAt(points, 0.5);
}

/** The point at a fraction (by length) of a polyline and the direction there. */
export function pointAt(points: [number, number][], f: number): { x: number; z: number; dx: number; dz: number } | null {
  if (!points.length) return null;
  if (points.length === 1) return { x: points[0][0], z: points[0][1], dx: 1, dz: 0 };
  const seg = points.slice(1).map((q, i) => Math.hypot(q[0] - points[i][0], q[1] - points[i][1]));
  let left = seg.reduce((a, b) => a + b, 0) * Math.min(1, Math.max(0, f));
  for (let i = 0; i < seg.length; i++) {
    if (seg[i] >= left && seg[i] > 0) {
      const k = left / seg[i], a = points[i], b = points[i + 1];
      return { x: a[0] + (b[0] - a[0]) * k, z: a[1] + (b[1] - a[1]) * k, dx: (b[0] - a[0]) / seg[i], dz: (b[1] - a[1]) / seg[i] };
    }
    left -= seg[i];
  }
  const a = points[points.length - 2], b = points[points.length - 1];
  return { x: b[0], z: b[1], dx: b[0] - a[0], dz: b[1] - a[1] };
}
