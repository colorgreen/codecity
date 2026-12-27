// Resource card: what the resource is in plain Polish, who uses it (readers, writers, the busiest districts), the
// entities kept in a database, the evidence lines from the code and a warning for links that bypass the layers.
import type { App } from '../../app/app';
import { h, plural } from '../dom';
import { facts, link, section } from '../panel';
import { aLink, bLink, shapeChip } from './common';
import { RESOURCE_INFO, topUsers } from '../../logic/resources';

export function resourceCard(app: App, id: string): boolean {
  const idx = app.idx!, r = app.world!.resources.find((x) => x.id === id);
  if (!r) return false;
  const info = RESOURCE_INFO[r.kind];
  const bypass = r.links.filter((l) => l.flags.includes('bypass'));
  const content: (Node | null)[] = [
    h('p', null, `${info.place[0].toUpperCase() + info.place.slice(1)}: ${info.what}.`, r.tech ? h('span', { class: 'muted' }, ` (${r.tech})`) : null),
    bypass.length ? h('p', { class: 'warn-row' }, '⚠ warstwa API/UI sięga tu bezpośrednio: ',
      ...bypass.flatMap((l, i) => [i ? ', ' : '', aLink(app, l.areaId)]), '. Dostęp powinien iść przez logikę albo repozytorium.') : null,
    facts([['Czyta', String(r.readers.length)], ['Pisze', String(r.writers.length)], ['Wszyscy używający', String(r.users.length)],
      ['Wyspa', idx.cities.get(r.cityId)?.name]]),
    section('Kto używa', h('ul', { class: 'links' }, ...topUsers(r).map((l) => h('li', { class: l.flags.includes('bypass') ? 'bypass' : '' },
      aLink(app, l.areaId), h('span', { class: 'muted' }, ` · ${l.buildings} ${plural(l.buildings, 'budynek', 'budynki', 'budynków')} · czyta ${l.reads}, pisze ${l.writes}`),
      l.flags.includes('bypass') ? h('span', { class: 'chip sev-bad' }, 'na skróty') : null)))),
  ];
  if (r.shapes.length) content.push(section(`Urobek: ${info.ore} (${r.shapes.length})`, h('div', { class: 'chips' }, ...r.shapes.map((sid) => {
    const s = idx.shapes.get(sid);
    return h('span', null, s ? shapeChip(s.kind) : null, ' ', link(s?.name ?? sid, () => app.select({ t: 'sh', id: sid })));
  }))));
  if (r.evidence.length) content.push(section('Ślady w kodzie', h('ul', { class: 'links evidence' }, ...r.evidence.map((e) => h('li', null,
    bLink(app, e.buildingId, (idx.building(e.buildingId)?.path ?? e.buildingId) + (e.line ? ':' + e.line : '')), ' ', h('span', { class: 'mono small muted' }, e.what))))));
  content.push(h('p', { class: 'muted small' }, 'Tory od zasobu do dzielnic są narysowane na mapie: szerokość to liczba odczytów i zapisów, strzałki pokazują, w którą stronę płynie więcej.'));
  app.panel.show(info.place[0].toUpperCase() + info.place.slice(1), r.name, ...content);
  return true;
}
