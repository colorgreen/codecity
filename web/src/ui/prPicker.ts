// Pull-request picker, open ones only (a merged one has nothing left to review): search, "with findings" filter; a row says the title, author, size, how the agents did and
// the findings (the source only when it is a scenario).
import type { App } from '../app/app';
import type { PrSummary } from '../types';
import { dateShort, h, num, toast } from './dom';
import { outcomeChip } from './cards/agent';
import { usdShort } from './where';
import { norm } from '../logic/search';
import { escStack } from '../logic/escape';

const VERDICT: Record<string, string> = {
  approved: 'zatwierdzony', changes_requested: 'do poprawy', commented: 'skomentowany',
  take: 'do przyjęcia', 'take-fix': 'do przyjęcia po poprawce', hold: 'wstrzymany',
};

/** Reload the list of the open picker (live refresh: new data from Friday); nothing when it is closed. */
let reloadOpen: (() => void) | null = null;
export function reloadOpenPrPicker(): void { reloadOpen?.(); }

export function openPrPicker(app: App): void {
  document.querySelector('.modal-back')?.remove();
  let all: PrSummary[] = [];
  const q = h('input', { type: 'search', class: 'search-in', placeholder: 'Szukaj po tytule, numerze lub autorze', 'aria-label': 'Szukaj pull requestów' });
  const only = h('input', { type: 'checkbox', id: 'pr-only' });
  const trouble = h('input', { type: 'checkbox', id: 'pr-trouble' });
  const list = h('ul', { class: 'pr-list' }, h('li', { class: 'muted' }, 'Wczytuję…'));
  // a layer of the Escape stack while open (logic/escape.ts)
  let unEsc = () => {};
  const close = () => { back.remove(); unEsc(); reloadOpen = null; };
  const render = () => {
    const t = norm(q.value.trim());
    const rows = all.filter((p) => (!only.checked || p.findings > 0) &&
      (!t || norm(`${p.number ?? ''} ${p.title} ${p.author}`).includes(t)));
    list.replaceChildren(...(rows.length ? rows.map((p) => h('li', null, h('button', {
      class: 'pr-row' + (app.turnCtl.turn?.pr.id === p.id ? ' on' : ''), type: 'button',
      onclick: async () => { close(); try { await app.turnCtl.open(p.id); } catch (e) { toast((e as Error).message, 'error'); } },
    },
    h('span', { class: 'pr-num' }, p.number ? '#' + p.number : 'hipot.'),
    h('span', { class: 'pr-main' }, h('span', { class: 'pr-title' }, p.title),
      h('span', { class: 'pr-meta' }, `${p.author} · ${dateShort(p.updatedAt)} · `,
        h('span', { class: 'add' }, '+' + num(p.additions)), ' ', h('span', { class: 'del' }, '−' + num(p.deletions))),
      p.outcome ? h('span', { class: 'pr-agent' }, outcomeChip(p.outcome),
        p.costUsd !== null && p.costUsd !== undefined ? h('span', { class: 'muted', title: 'koszt agentów' }, usdShort(p.costUsd)) : null,
        null) : null),
    h('span', { class: 'pr-side' },
      h('span', { class: 'chip ' + (p.findings ? 'warn' : 'ok') }, p.findings ? `${p.findings} zgłoszeń` : 'bez zgłoszeń'),
      p.verdict ? h('span', { class: 'chip' }, VERDICT[p.verdict] ?? p.verdict) : null,
      // only the exception is worth a chip: a made-up scenario among real PRs
      p.source === 'friday' ? null : h('span', { class: 'chip src' }, 'scenariusz'))))) : [h('li', { class: 'muted' }, all.length ? 'Brak otwartych pull requestów dla tych filtrów.' : 'Nie ma otwartych pull requestów.')]));
  };
  q.addEventListener('input', render);
  only.addEventListener('change', async () => { await load(); });
  trouble.addEventListener('change', async () => { await load(); });
  const load = async () => {
    try { all = await app.source.prs(app.key, only.checked, trouble.checked ? 'trouble' : 'new', true); render(); } catch (e) {
      list.replaceChildren(h('li', { class: 'err' }, 'Nie udało się wczytać listy: ' + (e as Error).message));
    }
  };
  const box = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'pr-h' },
    h('div', { class: 'm-head' }, h('h2', { id: 'pr-h' }, 'Otwarte pull requesty'),
      h('button', { class: 'btn', type: 'button', onclick: close }, 'Zamknij')),
    h('div', { class: 'm-tools' }, q, h('label', { class: 'check', for: 'pr-only' }, only, ' tylko ze zgłoszeniami'),
      h('label', { class: 'check', for: 'pr-trouble', title: 'kłopoty, potem poprawki, każde od najnowszych' }, trouble, ' najpierw kłopoty')),
    list,
    app.turnCtl.turn ? h('div', { class: 'm-foot' }, h('button', { class: 'btn', type: 'button', onclick: () => { close(); app.turnCtl.leave(); } }, 'Zakończ przegląd i wróć do mapy')) : null);
  const back = h('div', { class: 'modal-back', onclick: (e: Event) => { if (e.target === back) close(); } }, box);
  document.body.append(back);
  unEsc = escStack.push('pr-picker', () => { if (!back.isConnected) return false; back.remove(); reloadOpen = null; });
  q.focus();
  reloadOpen = () => void load();
  void load();
}
