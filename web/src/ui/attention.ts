// Attention markers over the 3D scene (owner's view): a gold marker per open owner decision at the place it is about,
// one status marker per PR with a problem, a small calm one per PR being worked on, and (layer "Jakość kodu") one marker
// per ranked estate by level. Screen-space declutter with the priority decision > critical > site > assess > bad > work > watch; what loses collapses into a "+N" chip on the winner.
// Shape and icon differ per level and status, not only colour (colour-vision deficiency).
import type { Stage } from '../scene/stage';
import type { SiteStatus } from '../types';
import { declutter, MARKER_PRIO, SITE_STATUS, type MarkerBox, type MarkerKind } from '../logic/insights';
import type { Sel } from '../app/state';
import { icon } from './icons';
import { escapeHtml } from './bubbles';
import { trackPopover } from './popovers';

export interface Marker {
  id: string; kind: MarkerKind; x: number; y: number; z: number;
  /** what a click selects */
  sel: Sel;
  label: string;
  /** rank number of critical and bad estates */
  rank?: number;
  status?: SiteStatus;
  /** somebody else's PR or question (layer "Cudze"): its own colour, never the owner's signals */
  foreign?: boolean;
  /** an assessment older than the file: quieter */
  stale?: boolean;
  /** short text on the marker (site: "#43") */
  tag?: string;
  /** the marker shows only when its area is at least this big on screen (px): watch dots wait for medium zoom */
  minPx?: number;
  rect?: { x: number; z: number; w: number; d: number };
  /** decision: the text "Czeka na Ciebie" shows once this rectangle (its city) is big on screen; from far a gold "?" */
  wideRect?: { x: number; z: number; w: number; d: number };
  /** decisions standing at the same place merged into this one marker: a tap opens the list */
  group?: { sel: Sel; label: string }[];
}

const WIDE_PX = 700;

/** Is the decision marker id (`dec:<id>`) one of a merged marker's decisions? */
function inGroup(m: Marker | undefined, id: string | null): boolean {
  return !!id && !!m?.group?.some((g) => 'dec:' + g.sel.id === id);
}

/** Rendered size (px) per kind, used by the declutter (bottom-centre anchored). */
export function markerSize(m: Pick<Marker, 'kind' | 'tag' | 'group'>, wide = true): { w: number; h: number } {
  switch (m.kind) {
    case 'decision': return m.group ? (wide ? { w: 150, h: 34 } : { w: 46, h: 38 }) : wide ? { w: 124, h: 34 } : { w: 28, h: 38 };
    case 'critical': return { w: 36, h: 46 };
    case 'bad': return { w: 30, h: 38 };
    case 'site': return { w: 28 + (m.tag ? m.tag.length * 7 + 8 : 0), h: 34 };
    case 'assess': return { w: 30 + (m.tag?.length ?? 1) * 8, h: 32 };
    case 'work': return { w: 20 + (m.tag ? m.tag.length * 6 + 6 : 0), h: 26 };
    case 'watch': return { w: 12, h: 16 };
  }
}

const SVG = (w: number, h: number, body: string) => `<svg class="am-shape" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true">${body}</svg>`;

/** Octagon (critical) with the rank number. */
function octagon(rank: number | undefined): string {
  const s = 34, c = 10;
  const pts = [[c, 1], [s - c, 1], [s - 1, c], [s - 1, s - c], [s - c, s - 1], [c, s - 1], [1, s - c], [1, c]].map((p) => p.join(',')).join(' ');
  return SVG(s, s, `<polygon points="${pts}" fill="none" stroke="rgba(40,20,10,.55)" stroke-width="4.6" stroke-linejoin="round"/>` +
    `<polygon points="${pts}" fill="#c8372d" stroke="#fff" stroke-width="2.4" stroke-linejoin="round"/>` +
    `<text x="17" y="22.5" text-anchor="middle" font-size="16" font-weight="800" fill="#fff">${rank ?? '!'}</text>`);
}

/** Upward triangle (bad) with the rank number. */
function triangle(rank: number | undefined): string {
  return SVG(30, 27, `<path d="M15 2 L28.5 25 L1.5 25 Z" fill="none" stroke="rgba(40,20,10,.55)" stroke-width="4.4" stroke-linejoin="round"/>` +
    `<path d="M15 2 L28.5 25 L1.5 25 Z" fill="#e07b28" stroke="#fff" stroke-width="2.2" stroke-linejoin="round"/>` +
    `<text x="15" y="22" text-anchor="middle" font-size="12.5" font-weight="800" fill="#fff">${rank ?? ''}</text>`);
}

export class AttentionOverlay {
  el: HTMLDivElement;
  private items: Marker[] = [];
  private nodes = new Map<string, HTMLButtonElement>();
  private chips = new Map<string, HTMLButtonElement>();
  /** screen boxes of the placed markers (labels avoid them) */
  rects: { x0: number; y0: number; x1: number; y1: number }[] = [];
  onPick: (m: Marker) => void = () => {};
  onMore: (ms: Marker[]) => void = () => {};
  onHover: (m: Marker | null) => void = () => {};
  /** marker highlighted from the panel */
  private hl: string | null = null;
  /** id of the selected marker's subject (drawn as selected) */
  selected: string | null = null;

  constructor(host: HTMLElement, private stage: Stage) {
    this.el = document.createElement('div');
    this.el.className = 'attention';
    host.append(this.el);
  }

  set(items: Marker[]): void {
    this.items = items;
    this.update();
  }

  highlight(id: string | null): void {
    if (this.hl === id) return;
    this.hl = id;
    for (const [k, n] of this.nodes) n.classList.toggle('hl', k === id || inGroup(this.current.get(n), id));
  }

  update(): void {
    const boxes: (MarkerBox & { m: Marker; wide: boolean })[] = [];
    this.items.forEach((m, order) => {
      if (m.minPx && m.rect && this.stage.screenSize(m.rect) < m.minPx) return;
      const p = this.stage.project(m.x, m.y, m.z);
      if (!p.visible) return;
      const wide = m.kind !== 'decision' || !m.wideRect || this.stage.screenSize(m.wideRect) > WIDE_PX;
      const s = markerSize(m, wide);
      boxes.push({ id: m.id, kind: m.kind, sx: p.sx, sy: p.sy, w: s.w, h: s.h, order, m, wide });
    });
    const placed = declutter(boxes, 3);
    const seen = new Set<string>();
    this.rects = [];
    for (const { item, hidden, sx, sy } of placed) {
      const m = item.m;
      seen.add(m.id);
      let n = this.nodes.get(m.id);
      if (!n) {
        n = document.createElement('button');
        n.type = 'button';
        const mm = () => this.current.get(n!);
        n.addEventListener('click', (e) => { e.stopPropagation(); const x = mm(); if (!x) return; if (x.group) this.openList(n!, x); else this.onPick(x); });
        n.addEventListener('pointerenter', () => { const x = mm(); if (x) this.onHover(x); });
        n.addEventListener('pointerleave', () => this.onHover(null));
        this.el.append(n);
        this.nodes.set(m.id, n);
      }
      this.current.set(n, m);
      this.render(n, m, item.wide);
      n.style.transform = `translate(${sx.toFixed(1)}px, ${sy.toFixed(1)}px)`;
      n.classList.toggle('moved', sx !== item.sx || sy !== item.sy);
      n.style.zIndex = String(MARKER_PRIO[m.kind] * 10);
      this.rects.push({ x0: sx - item.w / 2, y0: sy - item.h, x1: sx + item.w / 2, y1: sy });
      // the "+N" chip for collapsed lower markers
      let chip = this.chips.get(m.id);
      if (hidden.length) {
        if (!chip) {
          chip = document.createElement('button');
          chip.type = 'button';
          chip.className = 'am-more';
          chip.addEventListener('click', (e) => { e.stopPropagation(); const list = this.moreOf.get(chip!); if (list) this.onMore(list); });
          this.el.append(chip);
          this.chips.set(m.id, chip);
        }
        const list = [m, ...hidden.map((h) => h.m)];
        this.moreOf.set(chip, list);
        chip.textContent = '+' + hidden.length;
        const what = hidden.map((h) => h.m.label).join('; ');
        chip.title = `Jeszcze ${hidden.length} w tym miejscu: ${what}. Kliknij, żeby przybliżyć.`;
        chip.setAttribute('aria-label', chip.title);
        chip.style.transform = `translate(${(sx + item.w / 2 - 6).toFixed(1)}px, ${(sy - item.h - 4).toFixed(1)}px)`;
        chip.style.zIndex = String(MARKER_PRIO[m.kind] * 10 + 1);
      } else if (chip) { chip.remove(); this.chips.delete(m.id); }
    }
    for (const [k, n] of this.nodes) if (!seen.has(k)) { n.remove(); this.nodes.delete(k); }
    for (const [k, c] of this.chips) if (!seen.has(k)) { c.remove(); this.chips.delete(k); }
  }

  private list: HTMLElement | null = null;
  private untrack: (() => void) | null = null;

  /** The small list of a merged decision marker, next to it (kept on screen). */
  private openList(anchor: HTMLElement, m: Marker): void {
    this.closeList();
    const items = m.group ?? [];
    const el = document.createElement('div');
    el.className = 'am-list';
    el.setAttribute('role', 'menu');
    el.setAttribute('aria-label', m.label);
    const head = document.createElement('div');
    head.className = 'am-list-head';
    head.textContent = m.label;
    el.append(head);
    for (const it of items) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'am-list-item';
      b.setAttribute('role', 'menuitem');
      b.innerHTML = `${icon('ask', 'am-ico')}<span>${escapeHtml(it.label)}</span>`;
      b.addEventListener('click', (e) => { e.stopPropagation(); this.closeList(); this.onPick({ ...m, group: undefined, sel: it.sel, id: 'dec:' + it.sel.id }); });
      el.append(b);
    }
    document.body.append(el);
    const r = anchor.getBoundingClientRect(), W = window.innerWidth, H = window.innerHeight;
    const w = Math.min(320, W - 16);
    el.style.width = w + 'px';
    const left = Math.max(8, Math.min(W - w - 8, r.left + r.width / 2 - w / 2));
    const below = r.bottom + 6, hgt = el.offsetHeight;
    const top = below + hgt < H - 8 ? below : Math.max(8, r.top - hgt - 6);
    el.style.left = left + 'px';
    el.style.top = top + 'px';
    this.list = el;
    this.untrack = trackPopover(el, anchor, () => { this.untrack = null; this.closeList(); });
    (el.querySelector('.am-list-item') as HTMLElement | null)?.focus();
  }

  closeList(): void {
    this.untrack?.();
    this.untrack = null;
    this.list?.remove();
    this.list = null;
  }

  private current = new WeakMap<HTMLButtonElement, Marker>();
  private moreOf = new WeakMap<HTMLButtonElement, Marker[]>();

  private render(n: HTMLButtonElement, m: Marker, wide: boolean): void {
    const on = this.selected !== null && (this.selected === m.sel.id || inGroup(m, 'dec:' + this.selected));
    const cls = `am am-${m.kind}${m.foreign ? ' foreign' : ''}${m.stale ? ' stale' : ''}${m.status ? ' st-' + m.status : ''}${m.id === this.hl || inGroup(m, this.hl) ? ' hl' : ''}${on ? ' on' : ''}${wide ? '' : ' compact'}`;
    const sig = `${cls}|${m.rank ?? ''}|${m.tag ?? ''}|${m.label}|${m.group?.length ?? 0}`;
    if (n.dataset.sig === sig) return;
    n.dataset.sig = sig;
    n.className = cls;
    n.title = m.label;
    n.setAttribute('aria-label', m.label);
    switch (m.kind) {
      case 'critical': n.innerHTML = octagon(m.rank) + '<span class="am-stem"></span>'; break;
      case 'bad': n.innerHTML = triangle(m.rank) + '<span class="am-stem"></span>'; break;
      case 'watch': n.innerHTML = '<span class="am-dot"></span>'; break;
      case 'decision': {
        const k = m.group?.length ?? 0;
        const text = k ? (wide ? `<span>Czeka na Ciebie · ${k}</span>` : `<span class="am-n">${k}</span>`) : wide ? '<span>Czeka na Ciebie</span>' : '';
        n.innerHTML = `<span class="am-pill${k ? ' many' : ''}">${icon('ask', 'am-ico')}${text}</span><span class="am-stem"></span>`;
        if (k) n.setAttribute('aria-haspopup', 'menu');
        break;
      }
      case 'assess': n.innerHTML = `<span class="am-count">${icon('fix', 'am-ico')}${escapeHtml(m.tag ?? '')}</span><span class="am-stem"></span>`; break;
      case 'work': {
        // work going on: a small calm badge in one colour, the status only as its icon (problems and decisions stand out)
        const st = SITE_STATUS[m.status ?? 'open'];
        n.innerHTML = `<span class="am-badge">${icon(st.icon, 'am-ico')}</span>${m.tag ? `<span class="am-tag">${escapeHtml(m.tag)}</span>` : ''}<span class="am-stem"></span>`;
        break;
      }
      case 'site': {
        const st = SITE_STATUS[m.status ?? 'open'];
        n.innerHTML = `<span class="am-badge" style="--st:${st.color}">${icon(st.icon, 'am-ico')}</span>${m.tag ? `<span class="am-tag">${escapeHtml(m.tag)}</span>` : ''}<span class="am-stem"></span>`;
        break;
      }
    }
  }
}
