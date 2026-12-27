// Clickable notification bubbles over the 3D scene, aggregated by city and along the estate tree when far.
import { aggregate, type BubbleItem, type PlacedBubble } from '../logic/aggregate';
import type { Stage } from '../scene/stage';
import type { WorldIndex } from '../logic/worldIndex';
import { icon } from './icons';

export type BubbleState = 'open' | 'fix' | 'defer' | 'accept' | 'refuted' | 'smell' | 'agent';
export interface BubbleData extends BubbleItem {
  ref: { type: 'event' | 'smell'; id: string };
  kind: string;
  title: string;
  state: BubbleState;
  compact: boolean;
  /** shown only when the camera is close to its estate (warn smells outside a turn) */
  closeOnly?: boolean;
  /** owner's view: "close" means the estate fills a good part of the screen, not just 260 px */
  strictClose?: boolean;
}

const CLOSE_PX = 260;
const titleWidth = (t: string) => 44 + Math.min(t.length, 30) * 6.6;

const STATE_ICON: Partial<Record<BubbleState, string>> = { fix: 'fix', defer: 'defer', accept: 'accept' };
const STATE_LABEL: Record<BubbleState, string> = {
  open: 'bez decyzji', fix: 'ekipa wysłana', defer: 'odłożone jako remont', accept: 'przyjęte', refuted: 'obalone', smell: 'zapach kodu',
  agent: 'obserwacja pracy agenta, bez decyzji',
};

export class BubbleOverlay {
  el: HTMLDivElement;
  private items: BubbleData[] = [];
  private nodes = new Map<string, HTMLButtonElement>();
  /** screen boxes of the bubbles placed in the last update (used by labels to avoid them) */
  rects: { x0: number; y0: number; x1: number; y1: number }[] = [];
  onPick: (item: BubbleData) => void = () => {};
  onGroup: (items: BubbleData[], level: string) => void = () => {};

  constructor(host: HTMLElement, private stage: Stage, private index: () => WorldIndex | null) {
    this.el = document.createElement('div');
    this.el.className = 'bubbles';
    host.append(this.el);
  }

  set(items: BubbleData[]): void {
    this.items = items;
    this.update();
  }

  update(): void {
    const idx = this.index();
    if (!idx) return;
    const deepest = (i: BubbleData) => i.areaChain[i.areaChain.length - 1];
    const near = (id: string | undefined) => { const a = idx.area(id); return !a || this.stage.screenSize(a.rect) > CLOSE_PX; };
    const vmin = Math.min(this.el.clientWidth || 800, this.el.clientHeight || 600);
    const nearStrict = (id: string | undefined) => { const a = idx.area(id); return !a || this.stage.screenSize(a.rect) > Math.max(CLOSE_PX, vmin * 0.55); };
    const placed = aggregate(this.items.filter((i) => !i.closeOnly || (i.strictClose ? nearStrict(deepest(i)) : near(deepest(i)))), {
      project: (x, y, z) => this.stage.project(x, y, z),
      sizeOf: (level, id) => {
        const r = level === 'city' ? idx.cities.get(id)?.rect : idx.area(id)?.rect;
        return r ? this.stage.screenSize(r) : 9999;
      },
      cityPx: 230, areaPx: 150, minGap: 46,
    });
    const seen = new Set<string>();
    this.rects = [];
    // a bubble shows its title only when that does not cover another bubble (or an earlier title)
    const boxes: { x0: number; x1: number; y0: number; y1: number }[] = placed.map((p) => ({ x0: p.sx - 20, x1: p.sx + 20, y0: p.sy - 36, y1: p.sy }));
    const wide = new Set<string>();
    placed.forEach((p, i) => {
      const f = p.items[0];
      if (p.items.length !== 1 || f.compact || !near(deepest(f))) return;
      const w = titleWidth(f.title);
      const box = { x0: p.sx - w / 2, x1: p.sx + w / 2, y0: p.sy - 36, y1: p.sy };
      if (boxes.some((b, j) => j !== i && b.x0 < box.x1 && b.x1 > box.x0 && b.y0 < box.y1 && b.y1 > box.y0)) return;
      boxes[i] = box;
      wide.add(p.key);
    });
    for (const p of placed) {
      seen.add(p.key);
      let n = this.nodes.get(p.key);
      if (!n) {
        n = document.createElement('button');
        n.type = 'button';
        n.addEventListener('click', (e) => { e.stopPropagation(); this.click(n!); });
        this.el.append(n);
        this.nodes.set(p.key, n);
      }
      this.render(n, p, idx, wide.has(p.key));
      const w = n.offsetWidth || 40, hh = n.offsetHeight || 28;
      this.rects.push({ x0: p.sx - w / 2, y0: p.sy - hh - 8, x1: p.sx + w / 2, y1: p.sy });
    }
    for (const [k, n] of this.nodes) if (!seen.has(k)) { n.remove(); this.nodes.delete(k); }
  }

  private current = new WeakMap<HTMLButtonElement, PlacedBubble<BubbleData>>();
  private click(n: HTMLButtonElement): void {
    const p = this.current.get(n);
    if (!p) return;
    if (p.items.length === 1) this.onPick(p.items[0]);
    else this.onGroup(p.items, p.level);
  }

  private render(n: HTMLButtonElement, p: PlacedBubble<BubbleData>, idx: WorldIndex, close: boolean): void {
    this.current.set(n, p);
    const first = p.items.find((i) => i.severity === p.severity && i.state === 'open') ?? p.items.find((i) => i.severity === p.severity) ?? p.items[0];
    const single = p.items.length === 1;
    const compact = p.items.every((i) => i.compact);
    const quiet = p.open === 0;
    const state = single ? first.state : quiet ? 'quiet' : 'open';
    const pulse = p.items.some((i) => i.state === 'open' && i.severity === 'bad');
    const cls = `bubble sev-${p.severity} st-${state}${close ? ' close' : ''}${compact ? ' compact' : ''}${pulse ? ' pulse' : ''} lvl-${p.level}`;
    const sig = `${cls}|${p.items.length}|${first.id}|${p.open}`;
    if (n.dataset.sig !== sig) {
      n.dataset.sig = sig;
      n.className = cls;
      const stIcon = single ? STATE_ICON[first.state] : undefined;
      const where = p.level === 'city' ? idx.cities.get(first.cityId)?.name : p.level === 'area' ? idx.tree.label(p.groupId) : undefined;
      n.innerHTML = icon(first.kind, 'b-ico') +
        (close ? `<span class="b-title">${escapeHtml(first.title)}</span>` : '') +
        (stIcon ? `<span class="b-state">${icon(stIcon)}</span>` : '') +
        (!single ? `<span class="b-count">${p.items.length}</span>` : '');
      const label = single ? `${first.title} (${STATE_LABEL[first.state]})`
        : `${p.items.length} zgłoszeń${where ? ': ' + where : ''}, otwarte: ${p.open}`;
      n.title = label;
      n.setAttribute('aria-label', label);
    }
    n.style.transform = `translate(${p.sx.toFixed(1)}px, ${p.sy.toFixed(1)}px)`;
  }
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}
