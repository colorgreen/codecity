// A tooltip with content of its own (steps, a list of functions): shown while the pointer or the focus is on its anchor,
// on a touch screen by a tap. It floats over everything, so an open view never changes its height because of it. The
// pointer may move into it (links inside work).
import { h } from './dom';
import { escStack } from '../logic/escape';

let box: HTMLElement | null = null, owner: HTMLElement | null = null, timer = 0;
let unEsc: () => void = () => {};

export function hideTip(): void {
  clearTimeout(timer);
  if (!box) return;
  box.remove();
  owner?.removeAttribute('aria-describedby');
  box = owner = null;
  unEsc();
  removeEventListener('scroll', onScroll, true);
}
const later = (f: () => void, ms: number) => { clearTimeout(timer); timer = window.setTimeout(f, ms); };
/** scrolling inside the tip itself keeps it */
const onScroll = (e: Event) => { if (!(e.target instanceof Node && box?.contains(e.target))) hideTip(); };

function show(anchor: HTMLElement, content: () => (Node | string | null)[]): void {
  if (owner === anchor) { clearTimeout(timer); return; }
  hideTip();
  if (!anchor.isConnected) return;
  owner = anchor;
  box = h('div', { class: 'tip', role: 'tooltip', id: 'tip', onmouseenter: () => clearTimeout(timer), onmouseleave: () => later(hideTip, 150) }, ...content());
  document.body.append(box);
  anchor.setAttribute('aria-describedby', 'tip');
  unEsc = escStack.push('tip', () => { if (!box) return false; hideTip(); });
  const a = anchor.getBoundingClientRect(), b = box.getBoundingClientRect(), gap = 6, edge = 8;
  const above = a.bottom + gap + b.height > innerHeight - edge && a.top - gap - b.height > edge;
  box.style.left = `${Math.max(edge, Math.min(a.left, innerWidth - b.width - edge))}px`;
  box.style.top = `${above ? a.top - gap - b.height : Math.max(edge, Math.min(a.bottom + gap, innerHeight - b.height - edge))}px`;
  addEventListener('scroll', onScroll, true);
}

/** Give `el` a tooltip; returns `el`. */
export function withTip<T extends HTMLElement>(el: T, content: () => (Node | string | null)[]): T {
  el.classList.add('has-tip');
  let touch = false;
  el.addEventListener('pointerenter', (e) => { touch = e.pointerType === 'touch'; if (!touch) later(() => show(el, content), 120); });
  el.addEventListener('pointerleave', () => { if (!touch) later(hideTip, 150); });
  el.addEventListener('focus', () => { if (!touch) show(el, content); });
  el.addEventListener('blur', () => later(hideTip, 150));
  el.addEventListener('click', () => { if (touch) { if (owner === el) hideTip(); else show(el, content); } });
  return el;
}

if (typeof document !== 'undefined') document.addEventListener('pointerdown', (e) => {
  if (box && e.target instanceof Node && !box.contains(e.target) && !owner?.contains(e.target)) hideTip();
}, true);
