// Entity (granary) card with writers and readers highlighted on the map; schema card.
import type { App } from '../../app/app';
import { h } from '../dom';
import { facts, section } from '../panel';
import { bLink, linkList } from './common';
import { COL } from '../../app/sceneSync';
import { toCss } from '../../logic/lens';

export function entityCard(app: App, id: string): boolean {
  const e = app.idx!.entities.get(id);
  if (!e) return false;
  const sw = (c: number) => h('span', { class: 'sw ring', style: `background:${toCss(c)}` });
  app.panel.show('Spichlerz (encja)', e.name,
    facts([['Zdefiniowana w', bLink(app, e.buildingId)], ['Pola', String(e.fields.length)]]),
    section('Pola', h('table', { class: 'fields' }, h('tbody', null, ...e.fields.map((f) => h('tr', null,
      h('td', { class: 'mono' }, f.name), h('td', { class: 'mono muted' }, f.type),
      h('td', null, f.pk ? h('span', { class: 'chip ok' }, 'PK') : null, f.fk ? h('span', { class: 'chip' }, typeof f.fk === 'string' ? 'FK → ' + f.fk : 'FK') : null)))))),
    section(`Piszą (${e.writers.length})`, h('p', { class: 'legend-line' }, sw(COL.writer), ' pomarańczowy pierścień na mapie'), linkList(app, e.writers)),
    section(`Czytają (${e.readers.length})`, h('p', { class: 'legend-line' }, sw(COL.reader), ' niebieski pierścień na mapie'), linkList(app, e.readers)));
  return true;
}

export function schemaCard(app: App, id: string): boolean {
  const idx = app.idx!, s = idx.schemas.get(id);
  if (!s) return false;
  const uses = app.world!.gates.flatMap((g) => g.endpoints.filter((e) => e.request === id || e.response === id)
    .map((e) => ({ g, e, role: e.request === id ? 'żądanie' : 'odpowiedź' })));
  app.panel.show('Ładunek (schemat)', s.name,
    facts([['Zdefiniowany w', bLink(app, s.buildingId)]]),
    section('Pola', h('table', { class: 'fields' }, h('tbody', null, ...s.fields.map((f) => h('tr', null,
      h('td', { class: 'mono' }, f.name + (f.optional ? '?' : '')), h('td', { class: 'mono muted' }, f.type)))))),
    section(`Jeździ przez furtki (${uses.length})`, uses.length ? h('ul', { class: 'links' }, ...uses.map(({ e, role }) =>
      h('li', null, h('button', { class: 'link', type: 'button', onclick: () => app.select({ t: 'ep', id: e.id }) }, `${e.method} ${e.path}`),
        h('span', { class: 'muted' }, ' · ' + role)))) : h('p', { class: 'muted' }, 'nieużywany przez endpointy')));
  return true;
}
