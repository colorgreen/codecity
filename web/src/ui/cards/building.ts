// Building card: its role and state with up to three reasons (complexity and size against the limits, churn against
// the other files, sharing), this PR's change and findings, "Wejdź do środka"; the path, metrics, estates using it,
// smells, gates, data shapes, imports and routes wait in "Więcej". The inside of the file is the prefab view.
import type { App } from '../../app/app';
import { h, num, plural } from '../dom';
import { facts, link } from '../panel';
import { KIND_INFO } from '../../logic/kinds';
import { aLink, bLink, methodChip, shapeLinks } from './common';
import { groupUsage, shareCount } from '../../logic/shared';
import { estateChip } from './insight';
import { actions, allList, askButton, assessButton, button, group, more, reasons, topList, verdict } from './brief';
import { buildingBrief, toneWord } from '../../logic/brief';
import { ANNEX_INFO, annexOfChange, annexSummary, annexWords } from '../../logic/homestead';
import { previewSection } from './preview';
import { count } from '../../logic/plural';
import { statusWord } from '../../logic/changes';
import { depBlock } from './deps';
import { abstractionSection } from './abstraction';


export function buildingCard(app: App, id: string): boolean {
  const idx = app.idx!, b = idx.building(id);
  if (!b) return false;
  const det = app.details.get(id);
  const turn = app.turnCtl.turn;
  const events = turn?.events.filter((e) => e.buildingId === id) ?? [];
  const smells = app.world!.smells.filter((s) => s.buildingIds.includes(id));
  // in "Po" of a refactor proposal the buildings are the after-world's: a change finds its building by path
  const po = app.turnCtl.view === 'po';
  const changes = turn?.steps.flatMap((s) => s.changes).filter((c) => (po ? c.path === b.path || b.annexes.some((a) => a.path === c.path) : c.buildingId === id)) ?? [];
  const annexChange = changes.length ? annexOfChange(changes[changes.length - 1], b) : null;
  const info = KIND_INFO[b.kind] ?? KIND_INFO.other;
  const brief = buildingBrief(b, app.world!.buildings);
  const sevRank = (x: { severity: string }) => (x.severity === 'bad' ? 2 : x.severity === 'warn' ? 1 : 0);
  // in a turn the change and its findings come first: that is why the owner opened the card
  // the change line opens the change card (what the change of this file does), also in "Po" (matched by path)
  const last = changes[changes.length - 1];
  // an anchor, not a button: the line wraps as text on a narrow card (a button would wrap as one box)
  const change = last ? h('a', { class: 'ch-line', href: '#', role: 'button', title: 'Karta zmiany: co robi ta zmiana, diff i powody',
    onclick: (e: Event) => { e.preventDefault(); e.stopPropagation(); app.changeCtl.select(last.path, false); } },
    `W tym PR: ${statusWord(last.status)}${annexChange ? ' (' + ANNEX_INFO[annexChange.kind].name + ')' : ''} · `,
    h('span', { class: 'add' }, '+' + changes.reduce((n, c) => n + (c.additions ?? 0), 0)), ' ',
    h('span', { class: 'del' }, '−' + changes.reduce((n, c) => n + (c.deletions ?? 0), 0)), ' · ',
    h('span', { class: 'ch-go' }, 'Co się zmienia ›')) : null;
  const gates = idx.gateByBuilding.get(id) ?? [];
  const routes = idx.routesOfBuilding(id);
  const routeRow = (ri: number) => {
    const r = app.world!.routes[ri], e = idx.endpoints.get(r.endpointId);
    return h('span', null, e ? methodChip(e.ep.method) : null, ' ', link(e ? e.ep.path : r.id, () => app.select({ t: 'r', id: r.id })),
      r.fromBuildingId === id ? null : h('span', { class: 'muted' }, ' od ', bLink(app, r.fromBuildingId, idx.building(r.fromBuildingId)?.name)));
  };
  const bRow = (bid: string) => bLink(app, bid);
  // a homestead: one line naming its annexes ("ogródek: 6 historyjek · strażnica: 12 testów")
  const annexLine = b.annexes.length ? h('p', { class: 'annex-line' }, annexSummary(b.annexes)) : null;
  // a class or function picked in the search: its code is one click away
  const at = app.codeAt?.buildingId === id ? app.codeAt : null;
  const content: (Node | null)[] = [
    verdict(`${info.name}${brief.tone !== 'ok' || !changes.length ? ' · ' + toneWord(brief.tone) : ''}`, brief.tone),
    annexLine,
    abstractionSection(app, b.id),
    previewSection(app, b),
    reasons([change, ...brief.reasons].slice(0, 3)),
    events.length ? topList('Zgłoszenia', events, (e) => link(e.title, () => app.select({ t: 'ev', id: e.id }), e.title, 'sev-' + e.severity), { score: sevRank, which: 'najpoważniejsze' }) : null,
    po ? h('p', { class: 'small muted' }, 'Miasto po zmianie (propozycja): szczegóły pliku są w widoku „Przed”.')
      : actions(at ? button(`Kod: ${at.name} :${at.line}`, () => void app.prefab.openAt(id, at.line), { primary: true, title: `Wejdź do środka i pokaż kod w linii ${at.line}` }) : null,
        button('Wejdź do środka', () => void app.prefab.enter(id), { primary: !at, title: 'Cały kod pliku, jego funkcje i metryki' }),
        assessButton(app, b.path), askButton(app)),
    depBlock(app, { t: 'b', id }),
    more(
      h('p', { class: 'mono path-line' }, b.path),
      estateChip(app, b.id),
      h('p', { class: 'small muted' }, info.role),
      facts([['Osiedle', aLink(app, b.areaId)], ['Linie (NLOC)', num(b.nloc)], ['Funkcje', num(b.functions)], ['Maks. złożoność', num(b.maxCc)],
        ['Commity (60 dni)', num(b.churn)], ['Testy', b.hasTests === true ? 'tak' : b.hasTests === false ? 'nie' : null],
        ['Współdzielony', b.shared ? `${shareCount(b)} ${plural(shareCount(b), 'osiedle', 'osiedla', 'osiedli')}` : null]]),
      b.annexes.length ? group(`Przybudówki (${b.annexes.length})`, h('ul', { class: 'links annexes' }, ...b.annexes.map((a) => h('li', null,
        h('b', null, ANNEX_INFO[a.kind].name), a.count !== null ? h('span', { class: 'muted' }, ' · ' + annexWords(a).replace(/^[^:]*: /, '')) : null,
        h('div', { class: 'mono small' }, a.path), h('span', { class: 'muted small' }, count(a.nloc, 'linia', 'linie', 'linii')))))) : null,
      b.usedBy.length ? group(`Używany w (${b.usedBy.length})`, h('ul', { class: 'links' }, ...groupUsage(b.usedBy, idx.tree).flatMap((g) => g.areaIds.map((aid) => h('li', null, aLink(app, aid)))))) : null,
      smells.length ? group(`Zapachy kodu (${smells.length})`, h('ul', { class: 'links' }, ...smells.map((s) => h('li', null, link(s.title, () => app.select({ t: 'sm', id: s.id }), s.title, 'sev-' + s.severity))))) : null,
      gates.length ? group('Bramy obsługiwane tutaj', h('ul', { class: 'links' }, ...gates.map((g) => h('li', null, link(`${g.name} (${g.endpoints.length} furtek)`, () => app.select({ t: 'g', id: g.id })))))) : null,
      !det && !po ? h('p', { class: 'muted' }, 'Wczytuję szczegóły…') : null,
      det && det.shapes.length ? group(`Kształty danych (${det.shapes.length})`, shapeLinks(app, det.shapes)) : null,
      det ? group(`Importy: ${det.importsOut.length} wychodzące, ${det.importsIn.length} przychodzące`,
        topList('Importuje', det.importsOut, bRow), allList('Importuje', det.importsOut, bRow),
        topList('Importowany przez', det.importsIn, bRow), allList('Importowany przez', det.importsIn, bRow)) : null,
      det && det.endpoints.length ? group(`Endpointy (${det.endpoints.length})`, h('ul', { class: 'links' }, ...det.endpoints.map((eid) => {
        const e = idx.endpoints.get(eid);
        return h('li', null, e ? methodChip(e.ep.method) : null, ' ', link(e ? e.ep.path : eid, () => app.select({ t: 'ep', id: eid })));
      }))) : null,
      routes.length ? group(`Drogi przez bramy (${routes.length})`, topList('Drogi', routes, routeRow), allList('Drogi', routes, routeRow)) : null),
  ];
  app.panel.show(b.shared ? 'Budynek współdzielony' : 'Budynek', b.name, ...content);
  return true;
}
