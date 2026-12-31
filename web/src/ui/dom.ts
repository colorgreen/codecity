// Tiny DOM helpers (no framework).
import { ToastQueue } from '../logic/toasts';
import { visibleWidth } from '../logic/layout';
type Child = Node | string | number | null | undefined | false;
type Attrs = Record<string, string | number | boolean | ((e: Event) => void) | undefined | null>;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs | null = null, ...children: (Child | Child[])[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
      else if (k === 'class') el.className = String(v);
      else if (k === 'html') el.innerHTML = String(v);
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, String(v));
    }
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(typeof c === 'string' || typeof c === 'number' ? String(c) : c);
  }
  return el;
}

export function clear(el: Element): void { while (el.firstChild) el.removeChild(el.firstChild); }

const NUM = new Intl.NumberFormat('pl-PL');
export function num(n: number | null | undefined): string { return n === null || n === undefined ? '–' : NUM.format(n); }
export function usd(n: number): string {
  return new Intl.NumberFormat('pl-PL', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }).format(n);
}
export function plural(n: number, one: string, few: string, many: string): string {
  const m10 = n % 10, m100 = n % 100;
  if (n === 1) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}
export function dateShort(iso: string): string {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? iso : d.toLocaleDateString('pl-PL', { day: 'numeric', month: 'short', year: 'numeric' });
}

const toasts = new ToastQueue();
let onKeep: (msg: string, kind: 'info' | 'error', action: { label: string; run: () => void } | null) => void = () => {};
/** Who keeps the messages that must not be lost (ui/bell.ts). */
export function keepToasts(f: typeof onKeep): void { onKeep = f; }
const toastEls = new Map<number, HTMLElement>();
/** Width (px) of the map a box lies on that is not under the card (wide screens: the scene runs on under it). */
export function visibleMapWidth(el: HTMLElement): number {
  const r = el.getBoundingClientRect();
  const card = document.body.classList.contains('compact') ? null : document.querySelector<HTMLElement>('.panel:not([hidden])');
  return visibleWidth(r.left, r.right, card ? card.getBoundingClientRect().left : null);
}

let toastTimer = 0;

function dropToast(id: number): void {
  const el = toastEls.get(id);
  toastEls.delete(id);
  if (!el) return;
  el.classList.add('out');
  setTimeout(() => el.remove(), 400);
}

/** Wide screens: just above the bars docked at the bottom; phones: just under the top bar (and the turn bar). */
function placeToasts(host: HTMLElement): void {
  const shown = (sel: string) => [...document.querySelectorAll<HTMLElement>(sel)].filter((e) => !e.hidden && !e.closest('[hidden]') && e.offsetHeight > 0);
  if (document.body.classList.contains('compact')) {
    let top = 8;
    for (const e of shown('.topbar, .ctxbar')) top = Math.max(top, e.getBoundingClientRect().bottom + 6);
    host.style.top = top + 'px'; host.style.bottom = 'auto';
  } else {
    let bottom = 14;
    for (const e of shown('.selbar, .lensbar, .chronicle')) bottom = Math.max(bottom, window.innerHeight - e.getBoundingClientRect().top + 10);
    host.style.bottom = bottom + 'px'; host.style.top = 'auto';
  }
}

/**
 * Short message: bottom-centre above the docked bars on wide screens, under the top bar on phones (CSS), at most two
 * at once, each gone after a few seconds (errors stay a little longer). A tap dismisses it.
 */
/** A message at the bottom (phones: the top); `action` adds a button (e.g. "Cofnij") and keeps the toast up longer. */
export function toast(msg: string, kind: 'info' | 'error' = 'info', action?: { label: string; run: () => void }): void {
  let host = document.getElementById('toasts');
  if (!host) { host = h('div', { id: 'toasts', role: 'status', 'aria-live': 'polite' }); document.body.append(host); }
  // an error or something to click must not be lost when it fades: the bell keeps it
  if (kind === 'error' || action) onKeep(msg, kind, action ?? null);
  const { item, removed, fresh } = toasts.push(msg, kind, Date.now(), action ? 9000 : undefined);
  for (const id of removed) dropToast(id);
  if (fresh) {
    const close = () => { toasts.remove(item.id); dropToast(item.id); };
    const t = h('div', { class: 'toast ' + kind + (action ? ' with-action' : ''), onclick: close }, h('span', null, msg),
      action ? h('button', { class: 'btn toast-act', type: 'button', onclick: (e: Event) => { e.stopPropagation(); close(); action.run(); } }, action.label) : null);
    toastEls.set(item.id, t);
    host.append(t);
  }
  placeToasts(host);
  if (!toastTimer) {
    toastTimer = window.setInterval(() => {
      for (const id of toasts.expire(Date.now())) dropToast(id);
      placeToasts(host!);
      if (!toasts.items.length) { clearInterval(toastTimer); toastTimer = 0; }
    }, 300);
  }
}
