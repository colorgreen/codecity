// "Procesy" in the left column (ui/sideList.ts): the processes traced from the code, searchable, in the groups of
// logic/usecases.ts. A row shows the process on the map with the context bar; the list stays (on phones its sheet steps
// aside) and keeps its search and scroll for the bar's back step.
import type { App } from '../../app/app';
import type { SideListView } from '../sideList';
import { h, num, plural } from '../dom';
import { iconEl } from '../icons';
import { ACTOR_ICON, groupUseCases, useCaseFacts } from '../../logic/usecases';

export function processList(app: App): SideListView {
  // made inside the controller's constructor: `app.usecases` is read when used
  const ctl = () => app.usecases;
  const input = h('input', { class: 'search-in sl-search', type: 'search', placeholder: 'Szukaj procesu, ekranu, pliku…', 'aria-label': 'Szukaj procesu' });
  const head = h('p', { class: 'sl-sum muted small' });
  const body = h('div', { class: 'uc-list' });
  const el = h('div', { class: 'sl-content' }, input, head, body);
  let sig = '';
  input.addEventListener('input', () => { ctl().query = input.value; draw(); });
  const draw = () => {
    const uc = ctl();
    const list = uc.list ?? [];
    const cur = app.nav.is('uc') ? uc.current?.id ?? '' : '';
    const s = `${app.key}|${list.length}|${list[0]?.id ?? ''}|${uc.query}|${cur}|${uc.loading}|${uc.error ?? ''}`;
    if (s === sig) return;
    sig = s;
    if (input.value !== uc.query) input.value = uc.query;
    head.textContent = uc.loading ? 'Śledzę procesy w kodzie…' : uc.error ? 'Nie udało się wczytać procesów: ' + uc.error
      : `${num(list.length)} ${plural(list.length, 'proces prześledzony', 'procesy prześledzone', 'procesów prześledzonych')} z kodu: od ekranu, endpointu, zadania albo polecenia do danych.`;
    head.classList.toggle('error', !!uc.error);
    if (uc.loading || uc.error) { body.replaceChildren(); return; }
    const groups = groupUseCases(list, uc.query);
    if (!groups.length) { body.replaceChildren(h('p', { class: 'wh-empty' }, uc.query ? 'Nic nie pasuje do wyszukiwania.' : 'W kodzie nie znalazłem procesów.')); return; }
    body.replaceChildren(...groups.map((g) => h('section', { class: 'wh-sec uc-group' },
      h('h3', null, g.label, h('span', { class: 'wh-n' }, num(g.items.length))),
      h('ul', { class: 'wh-list uc-rows' }, ...g.items.map((u) => h('li', null, h('button', { class: 'uc-row' + (u.id === cur ? ' on' : ''), type: 'button', title: u.entry.path,
        'aria-current': u.id === cur ? 'true' : undefined, onclick: () => { app.side.picked(); void ctl().select(u.id); } },
      h('span', { class: 'uc-name' }, iconEl(ACTOR_ICON[u.actor.kind], 'ico uc-row-ico'), u.name),
      h('span', { class: 'uc-facts' }, useCaseFacts(u), u.confidence === 'partial' ? h('span', { class: 'chip uc-partial', title: 'Część wywołań nie dała się ustalić z kodu' }, 'niepełny') : null))))))));
    // the process on the map stays in view in the list
    if (cur) requestAnimationFrame(() => body.querySelector('.uc-row.on')?.scrollIntoView({ block: 'nearest' }));
  };
  return { id: 'uc', title: 'Procesy', el, render: draw, onOpen: () => ctl().ensureList() };
}
