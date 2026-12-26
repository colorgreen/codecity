// "List przewozowy" (waybill) of a route: what the cart carries and between whom.
import type { App } from '../../app/app';
import { h } from '../dom';
import { facts, link, section } from '../panel';
import { bLink, methodChip, schemaBlock } from './common';

export function waybillCard(app: App, routeId: string): boolean {
  const idx = app.idx!, r = idx.route(routeId);
  if (!r) return false;
  const e = idx.endpoints.get(r.endpointId);
  const g = idx.gates.get(r.gateId);
  const ri = idx.routeIndex.get(r.id)!;
  const others = idx.routesOfEndpoint(r.endpointId).filter((x) => x !== ri);
  const following = app.follow === ri;
  const content: (Node | null)[] = [
    h('p', { class: 'waybill-head' }, e ? methodChip(e.ep.method) : null, ' ', h('span', { class: 'mono' }, e?.ep.path ?? r.endpointId)),
    facts([
      ['Brama', g ? link(g.name, () => app.select({ t: 'g', id: g.id })) : r.gateId],
      ['Obsługa', e ? h('span', null, h('span', { class: 'mono' }, `${e.ep.function}()`), ' w ', bLink(app, r.toBuildingId)) : bLink(app, r.toBuildingId)],
      ['Nadawca', bLink(app, r.fromBuildingId)],
      ['Wołających', e ? String(e.ep.callers.length) : null],
    ]),
    section('Ładunek', h('div', { class: 'cargo-pair' },
      schemaBlock(app, r.cargo.request, 'Tam (żądanie)'), schemaBlock(app, r.cargo.response, 'Z powrotem (odpowiedź)'))),
    h('p', { class: 'muted small' }, 'Wóz ze skrzynią wiezie żądanie do bramy, wóz z workiem wraca z odpowiedzią.'),
    h('div', { class: 'row-btns' },
      h('button', { class: 'btn' + (following ? ' active' : ''), type: 'button', 'aria-pressed': String(following),
        onclick: () => (following ? (app.follow = null, app.sync()) : app.startFollow(ri)) }, following ? 'Przestań jechać za wozem' : 'Jedź za wozem'),
      e ? h('button', { class: 'btn', type: 'button', onclick: () => app.select({ t: 'ep', id: e.ep.id }) }, 'Furtka w bramie') : null),
  ];
  if (others.length) content.push(section(`Ta sama furtka woła też (${others.length})`, h('ul', { class: 'links' },
    ...others.map((o) => h('li', null, link(idx.building(app.world!.routes[o].fromBuildingId)?.path ?? '?', () => app.select({ t: 'r', id: app.world!.routes[o].id })))))));
  app.panel.show('List przewozowy', e ? `${e.ep.method} ${e.ep.path}` : r.id, ...content);
  return true;
}
