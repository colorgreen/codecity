// "Procesy" in the panel: the list of processes traced from the code (grouped, searchable) and one process as a
// readable sequence of stops. A bottom sheet on phones (the panel does that).
import type { App } from '../../app/app';
import { h, num, plural } from '../dom';
import { actions, button, more, reasons, verdict, group } from './brief';
import { condText, groupUseCases, KIND_LABEL, stepText, useCaseFacts, type UseCase, type UseCaseStep } from '../../logic/usecases';
import { stepColor } from '../../app/usecaseScene';

/** The list's search box and body stay the same nodes between renders (the panel keeps nodes it already shows). */
interface ListView { input: HTMLInputElement; body: HTMLElement; sig: string }
const views = new WeakMap<App, ListView>();

function listView(app: App): ListView {
  let v = views.get(app);
  if (!v) {
    const input = h('input', { class: 'uc-search', type: 'search', placeholder: 'Szukaj procesu, ekranu, pliku…', 'aria-label': 'Szukaj procesu' });
    input.addEventListener('input', () => { app.usecases.query = input.value; renderList(app, views.get(app)!); });
    v = { input, body: h('div', { class: 'uc-list' }), sig: '' };
    views.set(app, v);
  }
  return v;
}

function renderList(app: App, v: ListView): void {
  const uc = app.usecases, list = uc.list ?? [];
  const sig = `${app.key}|${list.length}|${list[0]?.id ?? ''}|${uc.query}`;
  if (sig === v.sig) return;
  v.sig = sig;
  const groups = groupUseCases(list, uc.query);
  if (!groups.length) { v.body.replaceChildren(h('p', { class: 'muted' }, uc.query ? 'Nic nie pasuje do wyszukiwania.' : 'W kodzie nie znalazłem procesów.')); return; }
  v.body.replaceChildren(...groups.map((g) => h('section', { class: 'p-sec uc-group' },
    h('h3', null, `${g.label} (${num(g.items.length)})`),
    h('ul', { class: 'uc-rows' }, ...g.items.map((u) => h('li', null, h('button', { class: 'uc-row', type: 'button', title: u.entry.path,
      onclick: () => void uc.select(u.id) },
    h('span', { class: 'uc-name' }, u.name),
    h('span', { class: 'uc-facts' }, useCaseFacts(u), u.confidence === 'partial' ? h('span', { class: 'chip uc-partial', title: 'Część wywołań nie dała się ustalić z kodu' }, 'niepełny') : null))))))));
}

export function useCasesCard(app: App): boolean {
  const uc = app.usecases;
  if (uc.current) return useCaseCard(app, uc.current);
  const v = listView(app);
  if (v.input.value !== uc.query) v.input.value = uc.query;
  const head = uc.loading ? h('p', { class: 'muted' }, 'Śledzę procesy w kodzie…')
    : uc.error ? h('p', { class: 'error' }, 'Nie udało się wczytać procesów: ' + uc.error)
      : null;
  if (!uc.loading && !uc.error) renderList(app, v);
  const total = uc.list?.length ?? 0;
  app.panel.show('Procesy', 'Procesy w kodzie',
    uc.list ? verdict(`${num(total)} ${plural(total, 'proces prześledzony', 'procesy prześledzone', 'procesów prześledzonych')} z kodu`, 'info') : null,
    head, v.input, uc.loading || uc.error ? null : v.body,
    more(h('p', { class: 'muted' }, 'Każdy proces zaczyna się w ekranie, akcji, endpoincie, zadaniu, wątku albo poleceniu i idzie wywołaniami funkcji aż do danych i systemów zewnętrznych. Wyliczone z kodu, bez uruchamiania aplikacji.')));
  return true;
}

function placeName(app: App, s: UseCaseStep): string {
  const res = (s.kind === 'read' || s.kind === 'write' || s.kind === 'external') && s.resourceId ? app.world!.resources.find((r) => r.id === s.resourceId) : undefined;
  if (res) return res.name;
  const b = s.buildingId ? app.idx!.building(s.buildingId) : undefined;
  return b?.name ?? s.path.split('/').pop() ?? s.path;
}

function useCaseCard(app: App, u: UseCase): boolean {
  const uc = app.usecases, idx = app.idx!, world = app.world!;
  const names = { resource: (id: string) => world.resources.find((r) => r.id === id)?.name, shape: (id: string) => idx.shapes.get(id)?.name };
  const res = u.resources.map((id) => names.resource(id)).filter((x): x is string => !!x);
  const head = `${u.length} ${plural(u.length, 'przystanek', 'przystanki', 'przystanków')}` +
    (u.areas.length > 1 ? `, przez ${u.areas.length} ${plural(u.areas.length, 'osiedle', 'osiedla', 'osiedli')}` : '') + (res.length ? `, dotyka: ${res.slice(0, 3).join(', ')}` : '');
  const why = reasons([
    u.confidence === 'partial' && !u.truncated ? 'Ślad niepełny: część wywołań nie dała się ustalić z kodu (wywołanie dynamiczne albo parametr bez typu).' : null,
    u.truncated ? 'Ślad ucięty: proces jest dłuższy niż 12 wywołań w głąb albo 60 przystanków.' : null,
    u.crosses.bridges.length ? `Przechodzi przez ${u.crosses.bridges.length === 1 ? 'most' : `${u.crosses.bridges.length} mosty`} na rzece.` : null,
  ]);
  const cur = uc.stop;
  const acts = actions(
    button('‹ Poprzedni', () => { uc.pause(); uc.prev(); }, { disabled: cur <= 0, title: 'Poprzedni przystanek (←)' }),
    button(uc.playing ? 'Pauza' : 'Odtwórz', () => uc.togglePlay(), { primary: true, title: 'Przejdź przystanki po kolei (spacja)' }),
    button('Następny ›', () => { uc.pause(); uc.next(); }, { disabled: cur >= u.steps.length - 1, title: 'Następny przystanek (→)' }),
    button('Lista', () => uc.backToList(), { title: 'Wróć do listy procesów' }));
  const steps = h('ol', { class: 'uc-steps' }, ...u.steps.map((s, i) => {
    const c = condText(s);
    const b = s.buildingId ? idx.building(s.buildingId) : undefined;
    return h('li', { class: 'uc-step' + (i === cur ? ' on' : '') + (s.cond ? ' cond' : ''), style: `--uc-c: #${stepColor(s).toString(16).padStart(6, '0')}`, 'data-depth': String(Math.min(s.depth, 6)) },
      h('button', { class: 'uc-step-btn', type: 'button', title: `${s.path}${s.line ? ':' + s.line : ''} · ${s.function}`, onclick: () => { uc.pause(); uc.goTo(i); } },
        h('span', { class: 'uc-num' }, String(i + 1)),
        h('span', { class: 'uc-step-main' },
          h('span', { class: 'uc-place' }, placeName(app, s)),
          h('span', { class: 'uc-what' }, stepText(s, names), c ? h('span', { class: 'chip uc-cond' }, c) : null))),
      i === cur && b ? h('button', { class: 'link uc-open', type: 'button', onclick: () => app.select({ t: 'b', id: b.id }, false) }, 'Karta budynku') : null);
  }));
  const entry = group('Początek', h('p', { class: 'muted' }, `${KIND_LABEL[u.kind]} · ${u.entry.path}${u.entry.line ? ':' + u.entry.line : ''}`,
    u.entry.declared ? ` (zgłoszone w ${u.entry.declared})` : '', u.entry.screens && u.entry.screens.length > 1 ? ` · ekrany: ${u.entry.screens.join(', ')}` : ''));
  app.panel.show('Proces · ' + KIND_LABEL[u.kind], u.name,
    verdict(head, u.confidence === 'partial' ? 'warn' : 'ok'), why, acts, steps,
    more(entry, group('Jak czytać', h('p', { class: 'muted' }, 'Numery stoją na budynkach i zasobach. Droga prowadzi od miejsca, które wywołuje, do wywoływanego. „warunkowo” to wywołanie w if albo except, „w pętli” w pętli.'))));
  // the stop in view stays in view in the list
  if (cur >= 0) requestAnimationFrame(() => app.panel.body.querySelector('.uc-step.on')?.scrollIntoView({ block: 'nearest' }));
  return true;
}
