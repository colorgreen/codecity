// A list in the left column, in place of "Gdzie patrzeć" (docs/contract.md, "Navigation: one way back"): the processes,
// the pull requests, later the estate split plan. The list keeps its own nodes, so its search and its scroll stay
// while a view picked from it is on the map; "‹ Gdzie patrzeć" (on phones the sheet's ×) gives the column back.
// On wide screens the list stays beside the view it opened; on phones it is a bottom sheet that steps aside when a row
// is picked and comes back with the context bar's back step.
//
// Reusable API, for a new list:
//   const list: SideListView = { id: 'split', title: 'Podział osiedla', el: myContent, render: () => refreshRows() };
//   app.side.toggle(list);   // the top bar's button: open, or give the column back to "Gdzie patrzeć"
//   app.side.picked();       // a row was picked (phones: the sheet steps aside for the map)
// A view entered from a row whose kind equals the list's `id` gets the bar's back step to this list (app/nav.ts).
import type { App } from '../app/app';
import { h } from './dom';
import { icon } from './icons';
import { dragToClose } from './sheet';

export interface SideListView {
  /** the list's id; the view a row opens has the same kind ('uc' processes, 'pr' pull requests) */
  id: string;
  /** the header, also the label of the bar's back step */
  title: string;
  /** the content, kept between openings */
  el: HTMLElement;
  /** called on every redraw of the app while the list is open */
  render(): void;
  /** the list was opened (fetch its data) */
  onOpen?(): void;
}

export class SideList {
  el: HTMLElement;
  current: SideListView | null = null;
  /** phones: the sheet is up (else it waits behind the view it opened) */
  private sheetOpen = false;
  private titleEl: HTMLElement;
  private body: HTMLElement;
  private scroll = new Map<string, number>();

  constructor(root: HTMLElement, private app: App) {
    this.titleEl = h('h2', { class: 'sl-title' });
    const back = h('button', { class: 'link sl-back', type: 'button', title: 'Wróć do listy „Gdzie patrzeć” (Esc)', onclick: () => this.close() },
      h('span', { class: 'ico-wrap', html: icon('back') }), 'Gdzie patrzeć');
    const grip = h('button', { class: 'sheet-grip', type: 'button', 'aria-label': 'Zamknij listę', onclick: () => this.close() });
    const x = h('button', { class: 'icon-btn sheet-close', type: 'button', 'aria-label': 'Zamknij listę', title: 'Zamknij', html: icon('close'), onclick: () => this.close() });
    this.body = h('div', { class: 'sl-body' });
    this.el = h('aside', { class: 'where sidelist', hidden: true, 'aria-labelledby': 'sl-title' },
      h('div', { class: 'wh-sheet-head' }, grip, x), h('div', { class: 'sl-head' }, back, this.titleEl), this.body);
    this.titleEl.id = 'sl-title';
    dragToClose(this.el, grip, () => this.close());
    (root.querySelector('.leftdock') ?? root).prepend(this.el);
  }

  is(id: string): boolean { return this.current?.id === id; }

  /** Open a list in the left column (another one gives way). */
  open(v: SideListView): void {
    this.keepScroll();
    this.current = v;
    this.sheetOpen = true;
    this.app.where.closeSheet();
    v.onOpen?.();
    this.app.sync();
    requestAnimationFrame(() => { this.body.scrollTop = this.scroll.get(v.id) ?? 0; });
  }

  /** "‹ Gdzie patrzeć": the column goes back to the owner's list. */
  close(sync = true): void {
    if (!this.current) return;
    this.keepScroll();
    this.current = null;
    this.sheetOpen = false;
    if (sync) this.app.sync();
  }

  toggle(v: SideListView): void { if (this.is(v.id)) this.close(); else this.open(v); }

  /** A row was picked: on phones the sheet steps aside so the map shows the view. */
  picked(): void { if (this.app.compact) { this.keepScroll(); this.sheetOpen = false; } }

  /** The view picked from the list left again: on phones the sheet comes back where it was. */
  reveal(): void {
    if (!this.current || !this.app.compact) return;
    this.sheetOpen = true;
    this.render();
    requestAnimationFrame(() => { this.body.scrollTop = this.scroll.get(this.current?.id ?? '') ?? 0; });
  }

  /** Shown: on wide screens while open (beside a view too), on phones only as the sheet without a view over it. */
  get shown(): boolean {
    const a = this.app;
    return !!this.current && !!a.world && !a.prefab.open && (!a.compact || (this.sheetOpen && !a.nav.active));
  }

  render(): void {
    const v = this.current, show = this.shown;
    if (!show && !this.el.hidden) this.keepScroll();
    this.el.hidden = !show;
    this.el.classList.toggle('sheet', this.app.compact);
    document.body.classList.toggle('has-sidelist', !!v && !this.app.prefab.open);
    document.body.classList.toggle('orders-open', show && v?.id === 'orders');
    document.body.classList.toggle('sidelist-sheet', show && this.app.compact);
    if (!v || !show) return;
    this.titleEl.textContent = v.title;
    if (v.el.parentElement !== this.body) this.body.replaceChildren(v.el);
    v.render();
  }

  private keepScroll(): void { if (this.current && !this.el.hidden) this.scroll.set(this.current.id, this.body.scrollTop); }
}
