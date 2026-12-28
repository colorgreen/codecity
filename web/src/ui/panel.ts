// Side panel (desktop) / bottom sheet (narrow screens) that hosts one card at a time.
import { h } from './dom';
import { dropPreviews as dropFrames } from './cards/preview';
import { icon } from './icons';
import { dragToClose } from './sheet';

export class Panel {
  el: HTMLElement;
  private head: HTMLElement;
  private titleEl: HTMLElement;
  private kicker: HTMLElement;
  body: HTMLElement;
  onClose: () => void = () => {};
  private sheetToggle: HTMLButtonElement;

  constructor(host: HTMLElement) {
    this.kicker = h('div', { class: 'p-kicker' });
    this.titleEl = h('h2', { class: 'p-title', id: 'panel-title' });
    const closeBtn = h('button', { class: 'icon-btn p-close', type: 'button', title: 'Zamknij (Esc)', 'aria-label': 'Zamknij panel', onclick: () => this.onClose() });
    closeBtn.innerHTML = icon('close');
    this.sheetToggle = h('button', { class: 'p-grip', type: 'button', 'aria-label': 'Zwiń lub rozwiń panel', onclick: (e: Event) => { e.stopPropagation(); this.el.classList.toggle('min'); } });
    this.head = h('div', { class: 'p-head' }, this.sheetToggle, h('div', { class: 'p-titles' }, this.kicker, this.titleEl), closeBtn);
    this.body = h('div', { class: 'p-body' });
    this.el = h('aside', { class: 'panel', 'aria-labelledby': 'panel-title', hidden: true }, this.head, this.body);
    host.append(this.el);
    // phones: dragging the handle down folds the sheet to its title; the title of a folded sheet opens it again
    dragToClose(this.el, this.sheetToggle, () => this.el.classList.add('min'));
    this.head.addEventListener('click', (e) => {
      if (this.el.classList.contains('min') && document.body.classList.contains('compact') && !(e.target as Element).closest('.p-close')) this.el.classList.remove('min');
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
