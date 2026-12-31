// The bell in the top bar with the list of recent notices (logic/notices.ts).
import { h, keepToasts, plural } from './dom';
import { icon } from './icons';
import { trackPopover } from './popovers';
import { NoticeLog, type Notice } from '../logic/notices';

const log = new NoticeLog();
let changed: () => void = () => {};

/** Something happened that the owner did not just ask for: it goes to the bell, no message pops up over the map. */
export function notify(text: string, tone: Notice['tone'] = 'info', action: Notice['action'] = null): void { log.add(text, Date.now(), tone, action); changed(); }
/** A message already shown as a toast (an error, an answer to a click) kept in the list; it does not count as new. */
function keepNotice(text: string, tone: Notice['tone'], action: Notice['action'] = null): void { log.add(text, Date.now(), tone, action, true); changed(); }
/** Another project: its notices are not about this one. */
export function clearNotices(): void { log.clear(); changed(); }

const ago = (at: number): string => new Date(at).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });

export class Bell {
  button: HTMLButtonElement;
  el: HTMLElement;
  private count = h('span', { class: 'count-badge', hidden: true });
  private untrack: (() => void) | null = null;
  /** the new ones of this opening stay marked while the list is open */
  private fresh = new Set<number>();

  constructor() {
    this.button = h('button', { class: 'icon-btn bell-btn', type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', onclick: () => this.toggle() }, h('span', { class: 'ico-wrap', html: icon('bell') }), this.count);
    this.el = h('section', { class: 'bell-list', hidden: true, 'aria-label': 'Powiadomienia' });
    changed = () => this.render();
    keepToasts(keepNotice);
    this.render();
  }

  get open(): boolean { return !this.el.hidden; }
  toggle(): void {
    if (this.open) { this.untrack?.(); this.hide(); return; }
    this.fresh = new Set(log.items.filter((n) => !n.seen).map((n) => n.id));
    this.el.hidden = false;
    this.button.setAttribute('aria-expanded', 'true');
    this.untrack = trackPopover(this.el, this.button, () => this.hide());
    this.render();
  }
  private hide(): void { this.untrack = null; this.el.hidden = true; this.button.setAttribute('aria-expanded', 'false'); this.fresh.clear(); }

  render(): void {
    if (this.open) { for (const n of log.items) if (!n.seen) this.fresh.add(n.id); log.seeAll(); }
    const n = log.unseen;
    this.count.hidden = !n;
    this.count.textContent = String(n);
    this.button.title = n ? `Powiadomienia: ${n} ${plural(n, 'nowe', 'nowe', 'nowych')}` : 'Powiadomienia';
    this.button.setAttribute('aria-label', this.button.title);
    if (!this.open) return;
    this.el.replaceChildren(h('h3', null, 'Powiadomienia'), log.items.length ? h('ul', null, ...log.items.map((x) => h('li', { class: `${x.tone}${this.fresh.has(x.id) ? ' new' : ''}` },
      h('time', null, ago(x.at)), h('span', null, x.text),
      x.action ? h('button', { class: 'btn small', type: 'button', onclick: () => { this.toggle(); x.action!.run(); } }, x.action.label) : null))) : h('p', { class: 'muted small' }, 'Nic nowego.'));
  }
}
