// "Granice" of a PR card (docs/contract.md, "Pull requests and the turn": `Turn.contexts`): one line per estate whose
// boundary the PR changes, new estates first, at most three in view and the rest in "Więcej"; a line flies to its
// estate in the current view ("Przed" or "Po") and lights its gate. A refactor proposal says plainly that it is one, with its note.
import type { App } from '../../app/app';
import type { Turn } from '../../types';
import { h } from '../dom';
import { link } from '../panel';
import { group } from './brief';
import { contextOrder, contextSentence } from '../../logic/boundary';
import { contextTarget } from '../../logic/after';
import { flyToBox } from '../../app/camera';
import { gateFocus } from '../../app/sceneSync';
import { MAX_REASONS } from '../../logic/brief';

/** The proposal line and the "Granice" lines (head: in view; more: for "Więcej"). */
export function boundsBlock(app: App, t: Turn): { head: HTMLElement | null; more: HTMLElement | null } {
  const ctx = contextOrder(t.contexts);
  const tc = app.turnCtl;
  const row = (c: (typeof ctx)[number]) => {
    const text = contextSentence(c);
    return h('li', { class: 'ctx ctx-' + c.status }, link(text, async () => {
      // a new estate stands only in the town after: its line opens "Po" (in "Przed" its place is empty land)
      if (t.after && c.status === 'added' && tc.view === 'przed') await tc.setView('po');
      const tg = contextTarget(c, tc.view, (id) => app.idx!.area(id), tc.otherWorld);
      // its estate outlined, its gate, bridge and the road to them lit (the card stays open); the view takes the gate in
      if (tg.areaId) { app.boundaryFocus = tg.areaId; app.sync(); }
      const gates = tg.areaId ? gateFocus(app)?.links.map((l) => l.gate) ?? [] : [];
      if (tg.rect) {
        const r = tg.rect, xs = [r.x, r.x + r.w, ...gates.map((g) => g.x)], zs = [r.z, r.z + r.d, ...gates.map((g) => g.z)];
        flyToBox(app, Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs), 40);
      }
    }, tg(c) ? 'Pokaż to osiedle na mapie' : text));
  };
  const tg = (c: (typeof ctx)[number]) => contextTarget(c, tc.view, (id) => app.idx!.area(id), tc.otherWorld).rect !== null;
  const note = t.plan?.note ?? null;
  const proposal = t.after ? h('p', { class: 'proposal-note' }, h('b', null, 'Propozycja, nie istniejący PR. '),
    tc.view === 'po' ? 'Na mapie miasto po tej zmianie.' : 'Na mapie dzisiejsze miasto; „Po” pokazuje miasto po zmianie (P).') : null;
  const noteEl = note && t.after ? h('p', { class: 'muted small clamp1', title: note, onclick: (e: Event) => (e.currentTarget as HTMLElement).classList.toggle('open') }, note) : null;
  const bounds = ctx.length ? h('div', { class: 'bounds' }, h('h4', null, 'Granice'),
    h('ul', { class: 'ctx-list' }, ...ctx.slice(0, MAX_REASONS).map(row))) : null;
  const head = proposal || noteEl || bounds ? h('div', { class: 'bounds-block' }, proposal, noteEl, bounds) : null;
  const rest = ctx.slice(MAX_REASONS);
  return { head, more: rest.length ? group(`Granice: pozostałe (${rest.length})`, h('ul', { class: 'ctx-list' }, ...rest.map(row))) : null };
}
