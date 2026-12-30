// One process traced from the code as a readable sequence of stops, in the panel (a bottom sheet on phones). The list
// of processes lives in the left column (ui/lists/processList.ts); the context bar leads back to it and to the map.
import type { App } from '../../app/app';
import { h, plural } from '../dom';
import { actions, button, more, reasons, verdict, group } from './brief';
import { ACTOR_ICON, condText, KIND_LABEL, resourceUse, stepText, type UseCase, type UseCaseStep } from '../../logic/usecases';
import { iconEl } from '../icons';
import { stepColor } from '../../app/usecaseScene';

function placeName(app: App, s: UseCaseStep, u: UseCase): string {
  if (s.index === 0 && u.kind === 'screen' && u.entry.label.startsWith('/')) return `ekran ${u.entry.label.split(',')[0]}`;
  const res = (s.kind === 'read' || s.kind === 'write' || s.kind === 'external') && s.resourceId ? app.world!.resources.find((r) => r.id === s.resourceId) : undefined;
  if (res) return res.name;
  const b = s.buildingId ? app.idx!.building(s.buildingId) : undefined;
  return b?.name ?? s.path.split('/').pop() ?? s.path;
}

export function useCaseCard(app: App, u: UseCase): boolean {
  const uc = app.usecases, idx = app.idx!, world = app.world!;
  const names = { resource: (id: string) => world.resources.find((r) => r.id === id)?.name, shape: (id: string) => idx.shapes.get(id)?.name,
    gate: (id: string) => world.gates.find((g) => g.id === id)?.name };
  const use = resourceUse(u);
  const res = u.resources.map((id) => { const n = names.resource(id); const how = use.get(id); return n ? (how ? `${n} (${how})` : n) : null; }).filter((x): x is string => !!x);
  const head = `${u.length} ${plural(u.length, 'przystanek', 'przystanki', 'przystanków')}` +
    (u.areas.length > 1 ? `, przez ${u.areas.length} ${plural(u.areas.length, 'osiedle', 'osiedla', 'osiedli')}` : '') + (res.length ? `, kończy w: ${res.slice(0, 2).join(', ')}` : '');
  const a = u.actor;
  const who = h('span', { class: 'uc-who' }, h('b', null, a.label), a.guess ? h('span', { class: 'chip uc-guess', title: 'Wyliczone z kodu, nie z uruchomienia: to tylko domysł' }, 'zgadnięty') : null);
  const why = reasons([
    a.reason ? `Kto zaczyna: ${a.label}, bo ${a.reason}.` : null,
    u.confidence === 'partial' && !u.truncated ? 'Ślad niepełny: część wywołań nie dała się ustalić z kodu (wywołanie dynamiczne albo parametr bez typu).' : null,
    u.truncated ? 'Ślad ucięty: proces jest dłuższy niż 12 wywołań w głąb albo 60 przystanków.' : null,
    u.crosses.bridges.length ? `Przechodzi przez ${u.crosses.bridges.length === 1 ? 'most' : `${u.crosses.bridges.length} mosty`} na rzece.` : null,
  ]);
  const verdictLine = verdict([h('span', { class: 'uc-verdict' }, h('span', { class: 'uc-who-line' }, iconEl(ACTOR_ICON[a.kind], 'ico uc-who-ico'), who),
    h('span', { class: 'uc-head' }, head))], u.confidence === 'partial' ? 'warn' : 'ok');
  const cur = uc.stop;
  const acts = actions(
    button('‹ Poprzedni', () => { uc.pause(); uc.prev(); }, { disabled: cur <= 0, title: 'Poprzedni przystanek (←)' }),
    button(uc.playing ? 'Pauza' : 'Odtwórz', () => uc.togglePlay(), { primary: true, title: 'Przejdź przystanki po kolei (spacja)' }),
    button('Następny ›', () => { uc.pause(); uc.next(); }, { disabled: cur >= u.steps.length - 1, title: 'Następny przystanek (→)' }));
  const steps = h('ol', { class: 'uc-steps' }, ...u.steps.map((s, i) => {
    const c = condText(s);
    const b = s.buildingId ? idx.building(s.buildingId) : undefined;
    return h('li', { class: 'uc-step' + (i === cur ? ' on' : '') + (s.cond ? ' cond' : ''), style: `--uc-c: #${stepColor(s).toString(16).padStart(6, '0')}`, 'data-depth': String(Math.min(s.depth, 6)) },
      h('button', { class: 'uc-step-btn', type: 'button', title: `${s.path}${s.line ? ':' + s.line : ''} · ${s.function}`, onclick: () => { uc.pause(); uc.goTo(i); } },
        h('span', { class: 'uc-num' }, String(i + 1)),
        h('span', { class: 'uc-step-main' },
          h('span', { class: 'uc-place' }, placeName(app, s, u)),
          h('span', { class: 'uc-what' }, stepText(s, names, u), c ? h('span', { class: 'chip uc-cond' }, c) : null))),
      i === cur && b ? h('button', { class: 'link uc-open', type: 'button', onclick: () => app.select({ t: 'b', id: b.id }, false) }, 'Karta budynku') : null);
  }));
  const entry = group('Początek', h('p', { class: 'muted' }, `${KIND_LABEL[u.kind]} · ${u.entry.path}${u.entry.line ? ':' + u.entry.line : ''}`,
    u.entry.declared ? ` (zgłoszone w ${u.entry.declared})` : '', u.entry.screens && u.entry.screens.length > 1 ? ` · ekrany: ${u.entry.screens.join(', ')}` : ''),
  u.entry.trigger ? h('p', { class: 'muted' }, `Akcja: ${u.entry.trigger.event} na <${u.entry.trigger.element}>, obsługa: ${u.entry.trigger.handler}`) : null);
  app.panel.show('Proces · ' + KIND_LABEL[u.kind], u.name,
    verdictLine, why, acts, steps,
    more(entry, group('Jak czytać', h('p', { class: 'muted' }, 'Znak na początku drogi (osoba, zegar, kolejka, system) to ten, kto zaczyna proces, zgadnięty z kodu (trasa ekranu, strażnik endpointu, harmonogram). Numery stoją na budynkach i zasobach, przy zasobie widać zapis albo odczyt. Droga prowadzi od miejsca, które wywołuje, do wywoływanego. „warunkowo” to wywołanie w if albo except, „w pętli” w pętli.'))));
  // the stop in view stays in view in the list
  if (cur >= 0) requestAnimationFrame(() => app.panel.body.querySelector('.uc-step.on')?.scrollIntoView({ block: 'nearest' }));
  return true;
}
