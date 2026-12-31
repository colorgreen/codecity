// Side panel (desktop) / bottom sheet (narrow screens) that hosts one card at a time.
import { h } from './dom';
import { dropPreviews as dropFrames } from './cards/preview';
import { icon } from './icons';
import { dragToClose } from './sheet';
import { clampPanelW, dragPanelW, panelWidth, savePanelW } from '../logic/panelWidth';

const store = (): Storage | null => { try { return globalThis.localStorage ?? null; } catch { return null; } };

/** Put the panel width into `--panel-w` (everything docked next to the panel follows it); phones keep their sheet. */
export function applyPanelWidth(w = panelWidth(store(), window.innerWidth)): number {
  document.documentElement.style.setProperty('--panel-w', w + 'px');
  return w;
}

/**
 * A drag handle on the left edge of a right-docked box (the panel, the code of a building): drag to resize, double
 * click for the default width, arrow keys by 24 px. The width is remembered.
 */
export function panelResizer(box: HTMLElement, onChange: () => void = () => {}): HTMLElement {
  const grip = h('div', { class: 'p-resize', role: 'separator', 'aria-orientation': 'vertical', tabindex: '0',
    'aria-label': 'Szerokość panelu: przeciągnij, dwuklik przywraca domyślną', title: 'Przeciągnij, żeby zmienić szerokość (dwuklik: domyślna)' });
  let drag: { id: number; right: number } | null = null;
  grip.addEventListener('pointerdown', (e) => {
    if (document.body.classList.contains('compact') || e.button !== 0) return;
    e.preventDefault();
    drag = { id: e.pointerId, right: box.getBoundingClientRect().right };
    grip.setPointerCapture(e.pointerId);
    document.body.classList.add('panel-resizing');
  });
  grip.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    applyPanelWidth(dragPanelW(drag.right, e.clientX, window.innerWidth));
  });
  const end = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return;
    drag = null;
    document.body.classList.remove('panel-resizing');
    savePanelW(store(), box.getBoundingClientRect().width);
    onChange();
  };
  grip.addEventListener('pointerup', end);
  grip.addEventListener('pointercancel', end);
  grip.addEventListener('dblclick', () => { savePanelW(store(), null); applyPanelWidth(); onChange(); });
  grip.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    e.stopPropagation();
    const w = clampPanelW(box.getBoundingClientRect().width + (e.key === 'ArrowLeft' ? 24 : -24), window.innerWidth);
    applyPanelWidth(w);
    savePanelW(store(), w);
    onChange();
  });
  return grip;
}

export class Panel {
  el: HTMLElement;
  private head: HTMLElement;
  private titleEl: HTMLElement;
  private kicker: HTMLElement;
  body: HTMLElement;
  onClose: () => void = () => {};
  /** "Pokaż na mapie": the camera goes to the card's subject only when asked */
  onShow: () => void = () => {};
  private showBtn = h('button', { class: 'icon-btn p-show', type: 'button', hidden: true, title: 'Pokaż na mapie', 'aria-label': 'Pokaż na mapie', html: icon('target'), onclick: (e: Event) => { e.stopPropagation(); this.onShow(); } });
  /** "Zapytaj": a question to Friday about the card's subject */
  onAsk: () => void = () => {};
  private askBtn = h('button', { class: 'btn small p-ask', type: 'button', hidden: true, title: 'Zapytaj Friday o ten element: sprawdzi to w plikach (Q)', onclick: (e: Event) => { e.stopPropagation(); this.onAsk(); } }, 'Zapytaj');
  set canAsk(on: boolean) { this.askBtn.hidden = !on; }
  set canShow(on: boolean) { this.showBtn.hidden = !on; }
  /** the owner changed the width */
  onResize: () => void = () => {};
  private sheetToggle: HTMLButtonElement;

  constructor(host: HTMLElement) {
    this.kicker = h('div', { class: 'p-kicker' });
    this.titleEl = h('h2', { class: 'p-title', id: 'panel-title' });
    const closeBtn = h('button', { class: 'icon-btn p-close', type: 'button', title: 'Zamknij (Esc)', 'aria-label': 'Zamknij panel', onclick: () => this.onClose() });
    closeBtn.innerHTML = icon('close');
    this.sheetToggle = h('button', { class: 'p-grip', type: 'button', 'aria-label': 'Zwiń lub rozwiń panel', onclick: (e: Event) => { e.stopPropagation(); this.el.classList.toggle('min'); } });
    this.head = h('div', { class: 'p-head' }, this.sheetToggle, h('div', { class: 'p-titles' }, this.kicker, this.titleEl), this.askBtn, this.showBtn, closeBtn);
    this.body = h('div', { class: 'p-body' });
    this.el = h('aside', { class: 'panel', 'aria-labelledby': 'panel-title', hidden: true }, this.head, this.body);
    this.el.append(panelResizer(this.el, () => this.onResize()));
    host.append(this.el);
    applyPanelWidth();
    window.addEventListener('resize', () => applyPanelWidth());
    // phones: dragging the handle down folds the sheet to its title; the title of a folded sheet opens it again
    dragToClose(this.el, this.sheetToggle, () => this.el.classList.add('min'));
    this.head.addEventListener('click', (e) => {
      if (this.el.classList.contains('min') && document.body.classList.contains('compact') && !(e.target as Element).closest('.p-close, .p-show, .p-ask')) this.el.classList.remove('min');
    });
  }

  get isOpen(): boolean { return !this.el.hidden; }

  /** Next show() of a new card starts minimised (bottom sheet only). */
  startMin = false;

  show(kicker: string, title: string, ...content: (Node | null | false | undefined)[]): HTMLElement {
    const same = this.titleEl.textContent === title && this.kicker.textContent === kicker && this.isOpen;
    const keepScroll = same ? this.body.scrollTop : 0;
    const min = same ? this.el.classList.contains('min') : this.startMin;
    this.startMin = false;
    this.kicker.textContent = kicker;
    this.titleEl.textContent = title;
    this.titleEl.title = title;
    // "Więcej" and full lists stay open while the same card re-renders; a new card opens with them folded
    const open = same ? new Set([...this.body.querySelectorAll<HTMLDetailsElement>('details[data-k]')].filter((d) => d.open).map((d) => d.dataset.k)) : new Set();
    // a node of the new content that is already in the body stays where it is (a preview's iframe would reload if it
    // moved); the rest is replaced around it
    const list = content.filter((c): c is Node => !!c);
    const keep = new Set(list.filter((c) => c.parentNode === this.body));
    for (const c of [...this.body.childNodes]) if (!keep.has(c)) { if (c instanceof Element) dropFrames(c); c.remove(); }
    let next: ChildNode | null = this.body.firstChild;
    for (const c of list) {
      if (c === next) { next = next.nextSibling; continue; }
      this.body.insertBefore(c, next);
    }
    if (open.size) for (const d of this.body.querySelectorAll<HTMLDetailsElement>('details[data-k]')) if (open.has(d.dataset.k)) d.open = true;
    this.el.hidden = false;
    this.el.classList.toggle('min', min);
    this.body.scrollTop = keepScroll;
    document.body.classList.add('panel-open');
    return this.body;
  }

  hide(): void {
    dropFrames(this.body);
    this.el.hidden = true;
    document.body.classList.remove('panel-open');
  }
}

/** A titled section inside a card. */
export function section(title: string, ...content: (Node | string | null | false | undefined)[]): HTMLElement {
  return h('section', { class: 'p-sec' }, h('h3', null, title), ...content);
}

/** Key / value rows. */
export function facts(rows: [string, Node | string | number | null | undefined][]): HTMLElement {
  return h('dl', { class: 'facts' }, ...rows.filter(([, v]) => v !== null && v !== undefined && v !== '')
    .flatMap(([k, v]) => [h('dt', null, k), h('dd', null, typeof v === 'number' ? String(v) : v as Node | string)]));
}

/** A link-looking button. */
export function link(label: string, onClick: () => void, title?: string, cls = ''): HTMLButtonElement {
  return h('button', { class: 'link ' + cls, type: 'button', title: title ?? label, onclick: (e: Event) => { e.stopPropagation(); onClick(); } }, label);
}

export function chip(label: string, cls = ''): HTMLSpanElement { return h('span', { class: 'chip ' + cls }, label); }
