// Card of a data shape (entity, schema or type): its fields, who writes and reads it, every building using it, the
// endpoints and roads carrying it, and "Pokaż na mapie" (the map already highlights all of it while selected).
import type { App } from '../../app/app';
import { h, plural } from '../dom';
import { facts, link, section } from '../panel';
import { bLink, fieldTable, linkList, methodChip, shapeChip, SHAPE_KIND } from './common';
import { COL } from '../../app/sceneSync';
import { toCss } from '../../logic/lens';
import { shapeTraffic } from '../../logic/cargo';
import { flyToSel } from '../../app/camera';

export function shapeCard(app: App, id: string): boolean {
  const idx = app.idx!, s = idx.shapes.get(id);
  if (!s) return false;
  const sw = (c: number) => h('span', { class: 'sw ring', style: `background:${toCss(c)}` });
  const t = shapeTraffic(app.world!, [id]);
  const eps = app.world!.gates.flatMap((g) => g.endpoints.filter((e) => e.request === id || e.response === id)
    .map((e) => ({ e, role: e.request === id ? 'żądanie' : 'odpowiedź' })));
  const others = s.users.filter((u) => !s.writers.includes(u) && !s.readers.includes(u));
  const content: (Node | null)[] = [
    h('div', { class: 'chips' }, shapeChip(s.kind), h('span', { class: 'chip' }, `${s.fields.length} ${plural(s.fields.length, 'pole', 'pola', 'pól')}`)),
    facts([['Zdefiniowany w', h('span', { class: 'mono' }, s.file + (s.line ? ':' + s.line : ''))],
      ['Plik', idx.building(buildingOfFile(app, s.file)) ? bLink(app, buildingOfFile(app, s.file)) : h('span', { class: 'muted' }, 'plik tylko z danymi (bez budynku)')],
      ['Używa', `${s.users.length} ${plural(s.users.length, 'budynek', 'budynki', 'budynków')}`],
      ['Jeździ', `${t.routes.length} ${plural(t.routes.length, 'droga', 'drogi', 'dróg')} przez bramy, ${t.roads.length} ${plural(t.roads.length, 'ulica', 'ulice', 'ulic')}`]]),
    h('div', { class: 'row-btns' }, h('button', { class: 'btn primary', type: 'button', onclick: () => flyToSel(app, { t: 'sh', id }) }, 'Pokaż na mapie'),
      h('span', { class: 'muted small' }, 'Użytkownicy w pierścieniach, drogi i ulice z tym ładunkiem podświetlone.')),
    section('Pola', fieldTable(s)),
  ];
  if (s.kind === 'entity') {
    content.push(section(`Piszą (${s.writers.length})`, h('p', { class: 'legend-line' }, sw(COL.writer), ' pomarańczowy pierścień'), linkList(app, s.writers)));
    content.push(section(`Czytają (${s.readers.length})`, h('p', { class: 'legend-line' }, sw(COL.reader), ' niebieski pierścień'), linkList(app, s.readers)));
  }
  content.push(section(s.kind === 'entity' ? `Inni użytkownicy (${others.length})` : `Używają (${s.users.length})`,
    h('p', { class: 'legend-line' }, sw(COL.user), ' fioletowy pierścień'), linkList(app, s.kind === 'entity' ? others : s.users)));
  if (eps.length) content.push(section(`Jeździ przez furtki (${eps.length})`, h('ul', { class: 'links' }, ...eps.map(({ e, role }) =>
    h('li', null, methodChip(e.method), ' ', link(e.path, () => app.select({ t: 'ep', id: e.id })), h('span', { class: 'muted' }, ' · ' + role))))));
  if (t.roads.length) content.push(section(`Ulice z tym ładunkiem (${t.roads.length})`, h('ul', { class: 'links' }, ...t.roads.slice(0, 30).map((rid) => {
    const r = idx.roads.get(rid)!;
    return h('li', null, link(`${idx.building(r.from)?.name ?? r.from} → ${idx.building(r.to)?.name ?? r.to}`, () => app.select({ t: 'st', id: rid })));
  }))));
  app.panel.show(`Ładunek · ${SHAPE_KIND[s.kind] ?? s.kind}`, s.name, ...content);
  return true;
}

function buildingOfFile(app: App, file: string): string | undefined {
  return app.world!.buildings.find((b) => b.path === file)?.id;
}
