// Pull-request picker: search, "with findings" filter, counts and source.
import type { App } from '../app/app';
import type { PrSummary } from '../types';
import { dateShort, h, num, toast } from './dom';
import { norm } from '../logic/search';

const VERDICT: Record<string, string> = {
  approved: 'zatwierdzony', changes_requested: 'do poprawy', commented: 'skomentowany',
  take: 'do przyjęcia', 'take-fix': 'do przyjęcia po poprawce', hold: 'wstrzymany',
};

export function openPrPicker(app: App): void {
  document.querySelector('.modal-back')?.remove();
  let all: PrSummary[] = [];
  const q = h('input', { type: 'search', class: 'search-in', placeholder: 'Szukaj po tytule, numerze lub autorze', 'aria-label': 'Szukaj pull requestów' });
  const only = h('input', { type: 'checkbox', id: 'pr-only' });
  const list = h('ul', { class: 'pr-list' }, h('li', { class: 'muted' }, 'Wczytuję…'));
  const close = () => { back.remove(); document.removeEventListener('keydown', esc); };
  const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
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
      h('span', { class: 'pr-meta' }, `${p.author} · ${dateShort(p.updatedAt)} · ${num(p.files)} plików · `,
        h('span', { class: 'add' }, '+' + num(p.additions)), ' ', h('span', { class: 'del' }, '−' + num(p.deletions)))),
    h('span', { class: 'pr-side' },
      h('span', { class: 'chip ' + (p.findings ? 'warn' : 'ok') }, p.findings ? `${p.findings} zgłoszeń` : 'bez zgłoszeń'),
      p.verdict ? h('span', { class: 'chip' }, VERDICT[p.verdict] ?? p.verdict) : null,
      h('span', { class: 'chip src' }, p.source === 'friday' ? 'z Friday' : 'scenariusz'))))) : [h('li', { class: 'muted' }, 'Brak pull requestów dla tych filtrów.')]));
  };
  q.addEventListener('input', render);
  only.addEventListener('change', async () => { await load(); });
  const load = async () => {
    try { all = await app.source.prs(app.key, only.checked); render(); } catch (e) {
      list.replaceChildren(h('li', { class: 'err' }, 'Nie udało się wczytać listy: ' + (e as Error).message));
    }
  };
  const box = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'pr-h' },
    h('div', { class: 'm-head' }, h('h2', { id: 'pr-h' }, 'Wybierz pull request do rozegrania'),
      h('button', { class: 'btn', type: 'button', onclick: close }, 'Zamknij')),
    h('p', { class: 'muted' }, 'Jeden pull request to jedna tura: budowa, inspekcja, decyzje i odbiór.'),
    h('div', { class: 'm-tools' }, q, h('label', { class: 'check', for: 'pr-only' }, only, ' tylko ze zgłoszeniami')),
    list,
    app.turnCtl.turn ? h('div', { class: 'm-foot' }, h('button', { class: 'btn', type: 'button', onclick: () => { close(); app.turnCtl.close(); } }, 'Zakończ grę i wróć do mapy')) : null);
  const back = h('div', { class: 'modal-back', onclick: (e: Event) => { if (e.target === back) close(); } }, box);
  document.body.append(back);
  document.addEventListener('keydown', esc);
  q.focus();
  void load();
}
