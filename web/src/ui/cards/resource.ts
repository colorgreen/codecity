// Resource card: what the resource is in one line, the layer bypass as the reason to worry, the three busiest users;
// all users, the entities kept here, the evidence lines and the reads and writes in Ruch wait in "Więcej".
import type { App } from '../../app/app';
import { h, plural } from '../dom';
import { facts, link } from '../panel';
import { aLink, bLink, shapeChip } from './common';
import { RESOURCE_INFO, topUsers } from '../../logic/resources';
import { resourceTrafficBlock } from './traffic';
import { allList, group, more, reasons, topList, verdict } from './brief';
import type { Resource } from '../../types';

export function resourceCard(app: App, id: string): boolean {
  const idx = app.idx!, r = app.world!.resources.find((x) => x.id === id);
  if (!r) return false;
  const info = RESOURCE_INFO[r.kind];
  const place = info.place[0].toUpperCase() + info.place.slice(1);
  const bypass = r.links.filter((l) => l.flags.includes('bypass'));
  const user = (l: Resource['links'][number]) => h('span', { class: l.flags.includes('bypass') ? 'bypass' : '' },
    aLink(app, l.areaId), h('span', { class: 'muted' }, ` · czyta ${l.reads}, pisze ${l.writes}`),
    l.flags.includes('bypass') ? h('span', { class: 'chip sev-bad' }, 'na skróty') : null);
  const users = topUsers(r, r.links.length);
  const ore = (sid: string) => { const s = idx.shapes.get(sid); return h('span', null, s ? shapeChip(s.kind) : null, ' ', link(s?.name ?? sid, () => app.select({ t: 'sh', id: sid }))); };
  const trace = (e: Resource['evidence'][number]) => h('span', null, bLink(app, e.buildingId, (idx.building(e.buildingId)?.path ?? e.buildingId) + (e.line ? ':' + e.line : '')), ' ', h('span', { class: 'mono small muted' }, e.what));
  app.panel.show(place, r.name,
    verdict(`${place}${r.tech ? ` (${r.tech})` : ''} · ${bypass.length ? 'dostęp na skróty' : 'w porządku'}`, bypass.length ? 'warn' : 'ok'),
    reasons([
      bypass.length ? h('span', null, 'Warstwa API/UI sięga tu bezpośrednio: ', ...bypass.slice(0, 3).flatMap((l, i) => [i ? ', ' : '', aLink(app, l.areaId)]),
        bypass.length > 3 ? ` i ${bypass.length - 3} innych` : '', '. Dostęp powinien iść przez logikę albo repozytorium.') : null,
      `Czyta ${r.readers.length}, pisze ${r.writers.length} ${plural(r.writers.length, 'plik', 'pliki', 'plików')}`,
    ]),
    topList('Kto używa', users, user, { which: 'najwięcej' }),
    more(
      h('p', { class: 'muted small' }, `${place}: ${info.what}.`),
      facts([['Wszyscy używający', String(r.users.length)], ['Wyspa', idx.cities.get(r.cityId)?.name]]),
      allList('Kto używa', users, user),
      app.shown === 'ruch' ? resourceTrafficBlock(app, r.id) : null,
      r.shapes.length ? group(`Urobek: ${info.ore} (${r.shapes.length})`, h('div', { class: 'chips' }, ...r.shapes.slice(0, 3).map(ore)), allList(`Urobek`, r.shapes, ore)) : null,
      r.evidence.length ? group(`Ślady w kodzie (${r.evidence.length})`, topList('Ślady', r.evidence, trace), allList('Ślady w kodzie', r.evidence, trace)) : null));
  return true;
}
