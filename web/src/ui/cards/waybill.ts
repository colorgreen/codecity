// "List przewozowy" (waybill) of a route: what would travel along it and between whom. The carts themselves drive on
// the "Ruch" map: the card leads there, to the request line this route belongs to.
import type { App } from '../../app/app';
import { h } from '../dom';
import { facts, link } from '../panel';
import { actions, allList, group, more, reasons, topList, verdict } from './brief';
import { bLink, methodChip, shapeBlock } from './common';

export function waybillCard(app: App, routeId: string): boolean {
  const idx = app.idx!, r = idx.route(routeId);
  if (!r) return false;
  const e = idx.endpoints.get(r.endpointId);
  const g = idx.gates.get(r.gateId);
  const ri = idx.routeIndex.get(r.id)!;
  const others = idx.routesOfEndpoint(r.endpointId).filter((x) => x !== ri);
  // the request line of Ruch carrying this route: same bridge, caller and handler estates
  const fromA = idx.areaOf(r.fromBuildingId), toA = idx.areaOf(r.toBuildingId);
  const line = app.world!.traffic.find((t) => t.kind === 'request' && (!g?.bridgeId || t.bridgeId === g.bridgeId)
    && !!t.fromAreaId && !!t.toAreaId && idx.tree.contains(t.fromAreaId, fromA) && idx.tree.contains(t.toAreaId, toA));
  const sh = (sid: string | null) => { const x = sid ? idx.shapes.get(sid) : undefined; return x ? link(x.name, () => app.select({ t: 'sh', id: x.id }), `${x.fields.length} pól`) : h('span', { class: 'muted' }, 'brak'); };
  const otherRow = (o: number) => link(idx.building(app.world!.routes[o].fromBuildingId)?.path ?? '?', () => app.select({ t: 'r', id: app.world!.routes[o].id }));
  app.panel.show('Droga · list przewozowy', e ? `${e.ep.method} ${e.ep.path}` : r.id,
    verdict([e ? methodChip(e.ep.method) : '', ' ', h('span', { class: 'mono' }, e?.ep.path ?? r.endpointId)], 'info'),
    reasons([
      h('span', null, bLink(app, r.fromBuildingId), ' → ', bLink(app, r.toBuildingId)),
      h('span', null, 'Tam: ', sh(r.cargo?.request ?? null), ' · z powrotem: ', sh(r.cargo?.response ?? null)),
      others.length ? `Tę furtkę woła też ${others.length} ${others.length === 1 ? 'inny plik' : 'innych plików'}` : null,
    ]),
    actions(
      line && !app.turnCtl.turn ? h('button', { class: 'btn', type: 'button', title: 'Mapa „Ruch”: linia zapytań, do której należy ta droga',
        onclick: () => { app.setMode('ruch'); app.select({ t: 'tr', id: line.id }); } }, 'Pokaż w ruchu') : null,
      e ? h('button', { class: 'btn', type: 'button', onclick: () => app.select({ t: 'ep', id: e.ep.id }) }, 'Furtka w bramie') : null),
    more(
      facts([
        ['Brama', g ? link(g.name, () => app.select({ t: 'g', id: g.id })) : r.gateId],
        ['Obsługa', e ? h('span', { class: 'mono' }, `${e.ep.function}()`) : null],
      ]),
      h('div', { class: 'cargo-pair' }, shapeBlock(app, r.cargo?.request ?? null, 'Tam (żądanie)'), shapeBlock(app, r.cargo?.response ?? null, 'Z powrotem (odpowiedź)')),
      others.length ? group(`Ta sama furtka woła też (${others.length})`, topList('Wołający', others, otherRow), allList('Wołający', others, otherRow)) : null));
  return true;
}
