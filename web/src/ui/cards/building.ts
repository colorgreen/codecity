// Building card: path and estate, metrics, sharing (every estate using it), turn changes and findings, gates,
// imports, cargo and routes. The inside of the file (props, exports, functions, code) is the prefab view.
import type { App } from '../../app/app';
import { h, num, plural } from '../dom';
import { chip, facts, link, section } from '../panel';
import { KIND_INFO } from '../../logic/kinds';
import { KIND_COLORS, toCss } from '../../logic/lens';
import { aLink, bLink, linkList, methodChip, shapeLinks } from './common';
import { groupUsage, shareCount } from '../../logic/shared';
import { estateChip } from './insight';

const FLAG: Record<string, string> = { overCc: 'złożoność > 10', big: 'ponad 400 linii', cycle: 'cykl importów', layer: 'łamie warstwy' };

export function buildingCard(app: App, id: string): boolean {
  const idx = app.idx!, b = idx.building(id);
  if (!b) return false;
  const det = app.details.get(id);
  const turn = app.turnCtl.turn;
  const events = turn?.events.filter((e) => e.buildingId === id) ?? [];
  const smells = app.world!.smells.filter((s) => s.buildingIds.includes(id));
  const changes = turn?.steps.flatMap((s) => s.changes).filter((c) => c.buildingId === id) ?? [];
  const info = KIND_INFO[b.kind] ?? KIND_INFO.other;
  const content: (Node | null)[] = [
    h('p', { class: 'mono path-line' }, b.path),
    estateChip(app, b.id),
    h('p', { class: 'kind-line' }, h('span', { class: 'sw', style: `background:${toCss(KIND_COLORS[b.kind] ?? KIND_COLORS.other)}` }),
      h('b', null, info.name), ' · ', info.role),
    h('div', { class: 'chips' }, b.shared ? chip(`wspólny: ${shareCount(b)} ${plural(shareCount(b), 'osiedle', 'osiedla', 'osiedli')}`, 'shared-chip') : null,
      ...b.flags.map((f) => chip(FLAG[f] ?? f, 'warn')),
      b.hasTests === true ? chip('ma testy', 'ok') : b.hasTests === false ? chip('bez testów', 'warn') : null),
    facts([['Miasto', idx.cities.get(b.cityId)?.name], ['Osiedle', aLink(app, b.areaId)], ['Linie (NLOC)', num(b.nloc)], ['Wielkość', `${b.size} z 4`],
      ['Funkcje', num(b.functions)], ['Maks. złożoność', num(b.maxCc)], ['Commity (60 dni)', num(b.churn)]]),
    h('div', { class: 'row-btns' }, h('button', { class: 'btn primary', type: 'button', onclick: () => void app.prefab.enter(id) }, 'Wejdź do środka'),
      h('span', { class: 'muted small' }, 'właściwości, eksporty, funkcje, kod')),
  ];
  if (b.usedBy.length) {
    const groups = groupUsage(b.usedBy, idx.tree);
    content.push(section(b.shared ? `Jeden budynek, używany w ${b.usedBy.length} ${plural(b.usedBy.length, 'osiedlu', 'osiedlach', 'osiedlach')}` : 'Używany też w',
      b.shared ? h('p', { class: 'muted small' }, 'Ulice na mapie prowadzą z każdego z tych osiedli; kliknij ulicę, żeby zobaczyć jej ładunek.') : null,
      h('ul', { class: 'links' }, ...groups.flatMap((g) => g.areaIds.map((aid) => h('li', null, aLink(app, aid)))))));
  }
  if (changes.length) content.push(section('W tym pull requeście', h('ul', { class: 'links' }, ...changes.map((c) =>
    h('li', null, `${c.status} `, h('span', { class: 'add' }, '+' + (c.additions ?? '?')), ' ', h('span', { class: 'del' }, '−' + (c.deletions ?? '?')))))));
  if (events.length) content.push(section('Zgłoszenia', h('ul', { class: 'links' }, ...events.map((e) =>
    h('li', null, link(e.title, () => app.select({ t: 'ev', id: e.id }), e.title, 'sev-' + e.severity))))));
  else if (smells.length) content.push(section('Zapachy kodu', h('ul', { class: 'links' }, ...smells.map((s) =>
    h('li', null, link(s.title, () => app.select({ t: 'sm', id: s.id }), s.title, 'sev-' + s.severity))))));
  const gates = idx.gateByBuilding.get(id) ?? [];
  if (gates.length) content.push(section('Bramy obsługiwane tutaj', h('ul', { class: 'links' }, ...gates.map((g) =>
    h('li', null, link(`${g.name} (${g.endpoints.length} furtek)`, () => app.select({ t: 'g', id: g.id })))))));
  if (!det) {
    content.push(h('p', { class: 'muted' }, 'Wczytuję szczegóły…'));
  } else {
    content.push(section(`Ładunki (${det.shapes.length})`, shapeLinks(app, det.shapes, 'nie używa kształtów danych')));
    content.push(section(`Importy (${det.importsOut.length} wychodzące, ${det.importsIn.length} przychodzące)`,
      h('p', { class: 'muted small' }, 'Ulice są na mapie, ze strzałką w stronę importowanego pliku: morskie importuje, niebieskie importowany przez. Kliknij ulicę, żeby zobaczyć ładunek.'),
      h('h4', { class: 'sub out' }, 'Importuje'), linkList(app, det.importsOut),
      h('h4', { class: 'sub in' }, 'Importowany przez'), linkList(app, det.importsIn)));
    if (det.endpoints.length) content.push(section('Endpointy', h('ul', { class: 'links' }, ...det.endpoints.map((eid) => {
      const e = idx.endpoints.get(eid);
      return h('li', null, e ? methodChip(e.ep.method) : null, ' ', link(e ? e.ep.path : eid, () => app.select({ t: 'ep', id: eid })));
    }))));
  }
  const routes = idx.routesOfBuilding(id);
  if (routes.length) content.push(section(`Drogi z wozami (${routes.length})`, h('ul', { class: 'links' }, ...routes.slice(0, 30).map((ri) => {
    const r = app.world!.routes[ri], e = idx.endpoints.get(r.endpointId);
    return h('li', null, e ? methodChip(e.ep.method) : null, ' ', link(e ? e.ep.path : r.id, () => app.select({ t: 'r', id: r.id })),
      r.fromBuildingId === id ? null : h('span', { class: 'muted' }, ' od ', bLink(app, r.fromBuildingId, idx.building(r.fromBuildingId)?.name)));
  }))));
  app.panel.show(b.shared ? 'Budynek współdzielony' : 'Budynek', b.name, ...content);
  return true;
}
