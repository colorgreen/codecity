// The "Co się zmieniło" window: merged PRs, what moved where, new and gone classes, files and estates, and the plan's
// changed dependencies. A row closes the window and flies to its place.
import type { App } from '../app/app';
import { ApiError } from '../data/source';
import { escStack } from '../logic/escape';
import { dependencySentence, isWarning, OVER_TIME, planShown } from '../logic/planChanges';
import { headline, isEmpty, moveText, periodLabel, PERIODS, prText, type Place, type Since, type WhatChanged } from '../logic/whatsnew';
import type { Sel } from '../app/state';
import { changeDot } from './cards/common';
import { dateShort, h } from './dom';
import { icon } from './icons';

const TOP = 8;

export function openWhatsNew(app: App, last: Since | null): void {
  document.querySelector('.modal-back.wn-modal')?.remove();
  const key = app.key;
  let since: Since = last ?? { days: 7 }, token = 0;
  const body = h('div', { class: 'wn-body' }), tabs = h('div', { class: 'wn-tabs', role: 'group', 'aria-label': 'Od kiedy' });
  const closeBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Zamknij', title: 'Zamknij (Esc)', html: icon('close'), onclick: () => close() });
  const modal = h('div', { class: 'modal wn', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'wn-title' },
    h('div', { class: 'm-head' }, h('h2', { id: 'wn-title' }, 'Co się zmieniło'), closeBtn), tabs, body);
  const back = h('div', { class: 'modal-back wn-modal', onclick: (e: Event) => { if (e.target === back) close(); } }, modal);
  const unEsc = escStack.push('whats-new', () => { if (!back.isConnected) return false; close(); });
  function close() { back.remove(); unEsc(); }
  document.body.append(back);
  closeBtn.focus();

  const go = (sel: Sel, label: string) => h('button', { class: 'link', type: 'button', title: 'Pokaż na mapie', onclick: () => { close(); app.select(sel, true); } }, label);
  const at = (p: Place, label: string) => (p.buildingId && app.idx?.building(p.buildingId) ? go({ t: 'b', id: p.buildingId }, label) : h('span', null, label));
  const by = (prs: number[]) => (prs.length ? h('span', { class: 'muted small' }, ' · ' + prText(prs)) : null);
  const fileName = (p: string) => p.split('/').pop()!;

  /** A titled list: the first rows, the rest folded; `total` when the server sent only a part. */
  function section<T>(title: string, items: T[], total: number, row: (x: T) => (Node | string | null)[]): HTMLElement | null {
    if (!items.length) return null;
    const li = (x: T) => h('li', null, ...row(x)), rest = items.slice(TOP);
    return h('section', null, h('h3', null, `${title} (${Math.max(total, items.length)})`), h('ul', { class: 'wn-list' }, ...items.slice(0, TOP).map(li)),
      rest.length ? h('details', null, h('summary', { class: 'small' }, `Pokaż kolejne (${rest.length})`), h('ul', { class: 'wn-list' }, ...rest.map(li))) : null,
      total > items.length ? h('p', { class: 'muted small' }, `Lista pokazuje ${items.length} z ${total}.`) : null);
  }

  function show(w: WhatChanged): void {
    if (isEmpty(w)) { body.replaceChildren(h('p', { class: 'muted' }, 'W tym czasie nic nie doszło.')); return; }
    const n = (k: string) => w.totals[k] ?? 0, name = (id: string) => app.idx?.area(id)?.name ?? id;
    // warnings first: a new cycle or a forbidden direction is what the owner has to see
    const deps = [...(w.plan?.dependencies ?? [])].sort((a, b) => Number(isWarning(b)) - Number(isWarning(a)));
    body.replaceChildren(...[
      h('p', null, h('b', null, headline(w))), w.note ? h('p', { class: 'muted small' }, w.note) : null,
      section('Przeniesione klasy i funkcje', w.moves, n('moves'), (m) => { const t = moveText(m); return [at(m.to, m.name), h('span', null, `: ${t.from} → ${t.to}`), by(m.prs)]; }),
      section('Przeniesione pliki', w.filesMoved, n('filesMoved'), (f) => [at(f, fileName(f.path)), h('span', { class: 'mono small' }, ` ${f.from} → ${f.path}`), by(f.prs)]),
      section('Nowe osiedla', w.areasAdded, n('areasAdded'), (a) => [a.areaId && app.idx?.area(a.areaId) ? go({ t: 'a', id: a.areaId }, a.path) : a.path]),
      section('Osiedla, których już nie ma', w.areasRemoved, n('areasRemoved'), (a) => [a.path]),
      section('Zmiany zależności', deps, deps.length, (d) => { const s = dependencySentence(d, name, OVER_TIME);
        return [h('div', { class: 'wn-dep' + (isWarning(d) ? ' wn-warn' : '') }, changeDot(planShown(d.status)), d.flowId ? go({ t: 'fl', id: d.flowId }, s) : h('span', null, s))]; }),
      section('Nowe klasy', w.classesAdded, n('classesAdded'), (c) => [at(c, c.symbol ?? ''), h('span', { class: 'muted small' }, ' ' + fileName(c.path)), by(c.prs)]),
      section('Usunięte klasy', w.classesRemoved, n('classesRemoved'), (c) => [h('span', null, c.symbol ?? ''), h('span', { class: 'muted small' }, ' ' + fileName(c.path)), by(c.prs)]),
      section('Nowe pliki', w.filesAdded, n('filesAdded'), (f) => [at(f, f.path), by(f.prs)]),
      section('Usunięte pliki', w.filesRemoved, n('filesRemoved'), (f) => [f.path, by(f.prs)]),
      section('Zmergowane zmiany', w.prs, w.commits, (p) => [h('b', null, p.number !== null ? `#${p.number} ` : p.sha.slice(0, 7) + ' '), p.title, h('span', { class: 'muted small' }, ' · ' + dateShort(p.at))]),
    ].filter((x): x is HTMLElement => !!x));
  }

  async function load(): Promise<void> {
    const mine = ++token, asked = since;
    const tab = (s: Since, label: string) => h('button', { class: 'btn', type: 'button', 'aria-pressed': String(JSON.stringify(s) === JSON.stringify(since)),
      onclick: () => { since = s; void load(); } }, label);
    tabs.replaceChildren(...[last ? tab(last, 'od ostatniej wizyty') : null, ...PERIODS.map((d) => tab({ days: d }, periodLabel(d)))].filter((x): x is HTMLButtonElement => !!x));
    body.replaceChildren(h('p', { class: 'muted', role: 'status' }, 'Porównuję commity… Przy większej zmianie potrwa to kilkanaście sekund.'));
    try {
      const w = await app.source.whatChanged!(key, asked);
      if (mine !== token || !back.isConnected || app.key !== key) return;
      show(w);
      if ('sha' in asked) app.whatsnew.seen(w.to);
    } catch (e) {
      if (mine !== token || !back.isConnected) return;
      // the last seen commit was rewritten away: remember the current one, so the offer does not come back for ever
      if ('sha' in asked && e instanceof ApiError && e.code === 'unknown_commit') app.whatsnew.seen(app.world?.project.sha ?? '');
      body.replaceChildren(h('p', { class: 'err' }, (e as Error).message));
    }
  }
  void load();
}
