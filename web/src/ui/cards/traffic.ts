// Cards of the "Ruch" map: a traffic line (what kind, between whom, how many places in the code send it and what it
// carries; bridge, resource and the other direction in "Więcej"), the lineage of an entity (who writes it, where it is
// kept, who reads it) and the reads and writes of a resource. Derived counts are places in the code, never load; a
// measured block shows only when telemetry has measured the line.
import type { App } from '../../app/app';
import type { Traffic } from '../../types';
import { h, plural } from '../dom';
import { facts, link, section } from '../panel';
import { aLink, shapeChip } from './common';
import { TRAFFIC_KINDS, TRAFFIC_STYLE, lineageCaption, lineageOf, measuredRows, placesText, trafficOfResource } from '../../logic/traffic';
import { actions, allList, more, reasons, verdict } from './brief';

/** A coloured chip of a traffic kind. */
export function kindChip(t: Pick<Traffic, 'kind'>): HTMLElement {
  const st = TRAFFIC_STYLE[t.kind];
  return h('span', { class: 'chip tr-kind', style: `--tr:${st.css}` }, st.label);
}

/** The measured block: present only when the line was measured (telemetry), absent otherwise. */
export function measuredBlock(t: Pick<Traffic, 'measured'>): HTMLElement | null {
  const rows = measuredRows(t.measured);
  return rows ? section('Zmierzone (telemetria)', facts(rows)) : null;
}

/** "osiedle A → osiedle B" or "osiedle → zasób" of a line, as links. */
function ends(app: App, t: Traffic): HTMLElement {
  const res = t.resourceId ? app.world!.resources.find((r) => r.id === t.resourceId) : undefined;
  const resLink = res ? link(res.name, () => app.select({ t: 'rs', id: res.id })) : null;
  const from = t.kind === 'read' && resLink ? resLink : aLink(app, t.fromAreaId);
  const to = t.kind === 'write' && resLink ? resLink : aLink(app, t.toAreaId);
  return h('span', null, from, ' → ', to);
}

export function trafficCard(app: App, id: string): boolean {
  const w = app.world!, t = w.traffic.find((x) => x.id === id);
  if (!t) return false;
  const idx = app.idx!, st = TRAFFIC_STYLE[t.kind];
  const bridge = t.bridgeId ? idx.bridges.get(t.bridgeId) : undefined;
  const res = t.resourceId ? w.resources.find((r) => r.id === t.resourceId) : undefined;
  // the other direction of the same road: responses for requests, and the other way round
  const pair = t.kind === 'request' || t.kind === 'response'
    ? w.traffic.find((x) => x.kind === (t.kind === 'request' ? 'response' : 'request') && x.bridgeId === t.bridgeId && x.fromAreaId === t.toAreaId && x.toAreaId === t.fromAreaId)
    : w.traffic.find((x) => x.kind === (t.kind === 'write' ? 'read' : 'write') && x.resourceId === t.resourceId && (x.fromAreaId ?? x.toAreaId) === (t.fromAreaId ?? t.toAreaId));
  const following = app.follow === t.id;
  const cargo = (sid: string) => { const s = idx.shapes.get(sid); return h('span', null, s ? shapeChip(s.kind) : null, ' ', link(s?.name ?? sid, () => app.select({ t: 'sh', id: sid }), s?.kind === 'entity' ? 'Pokaż, kto to zapisuje i kto czyta' : undefined)); };
  app.panel.show(`Ruch · ${st.label}`, lineName(app, t),
    verdict([kindChip(t), ' ', ends(app, t)], 'info'),
    reasons([
      h('span', { title: 'Tyle miejsc w kodzie wysyła ten ruch. To nie jest natężenie.' }, `W kodzie: ${placesText(t.count)}`),
      t.cargo.length ? h('span', null, `Wiezie ${t.cargo.length} ${plural(t.cargo.length, 'kształt', 'kształty', 'kształtów')}: `, ...t.cargo.slice(0, 3).flatMap((sid, i) => [i ? ', ' : '', cargo(sid)]), t.cargo.length > 3 ? ' …' : '')
        : 'Bez rozpoznanego ładunku: wóz jedzie pusty',
    ]),
    measuredBlock(t),
    actions(h('button', { class: 'btn' + (following ? ' active' : ''), type: 'button', 'aria-pressed': String(following),
      onclick: () => (following ? (app.follow = null, app.sync()) : app.startFollow(t.id)) }, following ? 'Przestań jechać za wozem' : 'Jedź za wozem')),
    more(
      h('p', { class: 'muted small' }, st.what[0].toUpperCase() + st.what.slice(1) + '.'),
      facts([
        ['Most', bridge ? link(bridge.name, () => app.select(bridge.gateIds.length === 1 ? { t: 'g', id: bridge.gateIds[0] } : { t: 'br', id: bridge.id })) : null],
        ['Zasób', res ? link(res.name, () => app.select({ t: 'rs', id: res.id })) : null],
        ['Druga strona', pair ? link(TRAFFIC_STYLE[pair.kind].plural, () => app.select({ t: 'tr', id: pair.id })) : null],
      ]),
      allList('Ładunek', t.cargo, cargo)));
  return true;
}

/** "web/features → api/orders" or "orders → Baza" for titles and the selection bar. */
export function lineName(app: App, t: Traffic): string {
  const area = (id: string | null) => (id ? app.idx!.tree.label(id) : '?');
  const res = t.resourceId ? app.world!.resources.find((r) => r.id === t.resourceId)?.name ?? t.resourceId : null;
  if (t.kind === 'write') return `${area(t.fromAreaId)} → ${res ?? area(t.toAreaId)}`;
  if (t.kind === 'read') return `${res ?? area(t.fromAreaId)} → ${area(t.toAreaId)}`;
  return `${area(t.fromAreaId)} → ${area(t.toAreaId)}`;
}

/** The lineage of a data shape on the shape card in Ruch: who writes it, where it is kept, who reads it. */
export function lineageBlock(app: App, shapeId: string): HTMLElement | null {
  const s = app.idx!.shapes.get(shapeId);
  if (!s) return null;
  const l = lineageOf(app.world!.traffic, shapeId);
  const res = (id: string) => { const r = app.world!.resources.find((x) => x.id === id); return r ? link(r.name, () => app.select({ t: 'rs', id })) : h('span', null, id); };
  const list = (ids: string[], f: (id: string) => HTMLElement) => ids.length ? h('span', null, ...ids.flatMap((id, i) => [i ? ', ' : '', f(id)])) : h('span', { class: 'muted' }, 'nikt');
  return section('W ruchu', h('p', { class: 'lineage-cap' }, lineageCaption(s.name, l)),
    facts([
      ['Zapisują', list(l.writers, (id) => aLink(app, id))],
      ['Trzymane w', l.resources.length ? list(l.resources, res) : null],
      ['Czytają', list(l.readers, (id) => aLink(app, id))],
      ['Przez mosty', l.carries.length ? `${l.carries.length} ${l.carries.length === 1 ? 'linia' : 'linii'} zapytań i odpowiedzi` : null],
    ]));
}

/** Reads and writes of a resource on its card in Ruch. */
export function resourceTrafficBlock(app: App, resourceId: string): HTMLElement | null {
  const lines = trafficOfResource(app.world!.traffic, resourceId);
  if (!lines.length) return null;
  const row = (t: Traffic) => h('li', null, kindChip(t), ' ', link(t.kind === 'write' ? app.idx!.tree.label(t.fromAreaId ?? '') : app.idx!.tree.label(t.toAreaId ?? ''),
    () => app.select({ t: 'tr', id: t.id })), h('span', { class: 'muted' }, ` · ${placesText(t.count)}`));
  const by = (k: Traffic['kind']) => lines.filter((t) => t.kind === k).sort((a, b) => b.count - a.count);
  return section('W ruchu',
    ...TRAFFIC_KINDS.filter((k) => k === 'write' || k === 'read').map((k) => by(k).length
      ? h('div', null, h('h4', null, `${TRAFFIC_STYLE[k].plural[0].toUpperCase() + TRAFFIC_STYLE[k].plural.slice(1)} (${by(k).length})`), h('ul', { class: 'links' }, ...by(k).map(row)))
      : null));
}
