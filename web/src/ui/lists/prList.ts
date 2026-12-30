// "Pull requesty" in the left column (ui/sideList.ts): the open PRs, each with the status icon its marker has on the map
// (a problem, work in progress), searchable. A row opens the PR's review; the list stays beside it (on phones its sheet
// steps aside and comes back with the context bar's back step).
import type { App } from '../../app/app';
import type { PrSummary } from '../../types';
import type { SideListView } from '../sideList';
import { dateShort, h, num, plural } from '../dom';
import { icon } from '../icons';
import { SITE_STATUS } from '../../logic/insights';
import { prRows } from '../../logic/prList';
import { openTurn } from '../cards/insight';

export function prList(app: App): SideListView {
  let all: PrSummary[] | null = null;
  let error: string | null = null;
  let loadedFor = '';
  let query = '';
  let sig = '';
  const input = h('input', { class: 'search-in sl-search', type: 'search', placeholder: 'Szukaj po tytule, numerze lub autorze', 'aria-label': 'Szukaj pull requestów' });
  const head = h('p', { class: 'sl-sum muted small' });
  const body = h('ul', { class: 'wh-list pr-rows' });
  const el = h('div', { class: 'sl-content' }, input, head, body);
  input.addEventListener('input', () => { query = input.value; draw(); });
  const load = async () => {
    const key = app.key;
    loadedFor = key;
    try { all = await app.source.prs(key, false, 'new', true); error = null; } catch (e) { error = (e as Error).message; }
    if (app.key === key) { sig = ''; draw(); }
  };
  const draw = () => {
    if (loadedFor !== app.key) { all = null; void load(); }
    const cur = app.nav.is('pr') ? app.turnCtl.turn?.pr.id ?? '' : '';
    const s = `${app.key}|${all?.length ?? -1}|${all?.[0]?.id ?? ''}|${app.insights.data?.generatedAt ?? ''}|${query}|${cur}|${error ?? ''}`;
    if (s === sig) return;
    sig = s;
    if (error) { head.textContent = 'Nie udało się wczytać listy: ' + error; body.replaceChildren(); return; }
    if (!all) { head.textContent = 'Wczytuję…'; body.replaceChildren(); return; }
    const rows = prRows(all, app.insights.sites, query);
    head.textContent = all.length ? `${num(all.length)} ${plural(all.length, 'otwarty pull request', 'otwarte pull requesty', 'otwartych pull requestów')}; najpierw te z problemem.` : 'Nie ma otwartych pull requestów.';
    body.replaceChildren(...(rows.length ? rows.map(({ pr, status, group }) => {
      const info = status ? SITE_STATUS[status] : null;
      const work = group === 'work' || group === 'foreign';
      const ico = h('span', { class: 'wh-ico site' + (work ? ' work' : '') + (info ? '' : ' none'), style: info && !work ? `--st:${info.color}` : null, html: icon(info?.icon ?? 'pr'),
        title: info?.label ?? 'bez stanu w Friday' });
      return h('li', null, h('button', { class: 'wh-row pr-row' + (pr.id === cur ? ' on' : ''), type: 'button', 'aria-current': pr.id === cur ? 'true' : undefined,
        onclick: () => { app.side.picked(); void openTurn(app, pr.id); },
        onpointerenter: () => app.hoverMarker(status && (group !== 'foreign' || app.layers.foreign) ? { t: 'site', id: pr.id } : null), onpointerleave: () => app.hoverMarker(null) },
      ico,
      h('span', { class: 'wh-main' },
        h('span', { class: 'wh-name clamp2' }, pr.number !== null ? h('span', { class: 'pr-num' }, `#${pr.number} `) : h('span', { class: 'pr-num' }, 'hipot. '), pr.title),
        h('span', { class: 'wh-meta' }, [group === 'foreign' ? 'cudzy' : null, info?.label, pr.author, dateShort(pr.updatedAt)].filter(Boolean).join(' · '))),
      h('span', { class: 'wh-side' }, pr.findings ? h('span', { class: 'chip warn', title: 'uwagi recenzji' }, `${pr.findings} ${plural(pr.findings, 'uwaga', 'uwagi', 'uwag')}`) : null,
        h('span', { class: 'wh-age' }, h('span', { class: 'add' }, '+' + num(pr.additions)), ' ', h('span', { class: 'del' }, '−' + num(pr.deletions))))));
    }) : [h('li', { class: 'wh-empty' }, 'Nic nie pasuje do wyszukiwania.')]));
  };
  return { id: 'pr', title: 'Pull requesty', el, render: draw, onOpen: () => void load() };
}
