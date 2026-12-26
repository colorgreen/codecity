// Building card: path, metrics, functions, imports (with streets on demand), entities, schemas, endpoints.
import type { App } from '../../app/app';
import { h, num } from '../dom';
import { chip, facts, link, section } from '../panel';
import { KIND_INFO } from '../../logic/kinds';
import { KIND_COLORS, toCss } from '../../logic/lens';
import { bLink, linkList, methodChip } from './common';

const FLAG: Record<string, string> = { overCc: 'złożoność > 10', big: 'ponad 400 linii', cycle: 'cykl importów', layer: 'łamie warstwy' };

export function buildingCard(app: App, id: string): boolean {
  const idx = app.idx!, b = idx.building(id);
  if (!b) return false;
  const det = app.details.get(id);
  const city = idx.cities.get(b.cityId), dist = idx.districts.get(b.districtId);
  const turn = app.turnCtl.turn;
  const events = turn?.events.filter((e) => e.buildingId === id) ?? [];
  const smells = app.world!.smells.filter((s) => s.buildingIds.includes(id));
  const changes = turn?.steps.flatMap((s) => s.changes).filter((c) => c.buildingId === id) ?? [];
  const content: (Node | null)[] = [
    h('p', { class: 'mono path-line' }, b.path),
    h('p', { class: 'kind-line' }, h('span', { class: 'sw', style: `background:${toCss(KIND_COLORS[b.kind] ?? KIND_COLORS.other)}` }),
      h('b', null, (KIND_INFO[b.kind] ?? KIND_INFO.other).name), ' · ', (KIND_INFO[b.kind] ?? KIND_INFO.other).role),
    h('div', { class: 'chips' }, ...b.flags.map((f) => chip(FLAG[f] ?? f, 'warn')),
      b.hasTests === true ? chip('ma testy', 'ok') : b.hasTests === false ? chip('bez testów', 'warn') : null),
    facts([['Miasto', city?.name], ['Dzielnica', dist?.name], ['Linie (NLOC)', num(b.nloc)], ['Wielkość', `${b.size} z 4`], ['Funkcje', num(b.functions)],
      ['Maks. złożoność', num(b.maxCc)], ['Commity (60 dni)', num(b.churn)]]),
  ];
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
    const fns = [...det.functions].sort((a, z) => z.cc - a.cc);
    content.push(section(`Funkcje (${det.functions.length})`, fns.length ? h('table', { class: 'fields fns' }, h('tbody', null,
      ...fns.slice(0, 40).map((f) => h('tr', { class: f.cc > 10 ? 'hot' : '' }, h('td', { class: 'mono' }, f.name),
        h('td', { class: 'num', title: 'złożoność cyklomatyczna' }, 'CC ' + f.cc), h('td', { class: 'num muted' }, `${f.nloc} l.`),
        h('td', { class: 'num muted' }, ':' + f.line))))) : h('p', { class: 'muted' }, 'brak funkcji')));
    const toggle = h('button', { class: 'btn small', type: 'button', 'aria-pressed': String(app.streets),
      onclick: () => { app.streets = !app.streets; app.sync(); } }, app.streets ? 'Ukryj ulice' : 'Pokaż ulice na mapie');
    content.push(section(`Importy (${det.importsOut.length} wychodzące, ${det.importsIn.length} przychodzące)`,
      (det.importsOut.length || det.importsIn.length) ? toggle : null,
      h('h4', { class: 'sub out' }, 'Importuje'), linkList(app, det.importsOut),
      h('h4', { class: 'sub in' }, 'Importowany przez'), linkList(app, det.importsIn)));
    if (det.entities.length) content.push(section('Encje (spichlerze)', h('ul', { class: 'links' }, ...det.entities.map((eid) =>
      h('li', null, link(idx.entities.get(eid)?.name ?? eid, () => app.select({ t: 'en', id: eid })))))));
    if (det.schemas.length) content.push(section('Schematy (ładunki)', h('ul', { class: 'links' }, ...det.schemas.map((sid) =>
      h('li', null, link(idx.schemas.get(sid)?.name ?? sid, () => app.select({ t: 'sc', id: sid })))))));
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
  app.panel.show('Budynek', b.name, ...content);
  return true;
}
