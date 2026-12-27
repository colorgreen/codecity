// Gate card: the toll house of a group of endpoints: how many wickets nobody calls, the three most called; a selected
// wicket says who calls it and what it carries. Bridge, handler, every wicket, callers and routes wait in "Więcej".
import type { App } from '../../app/app';
import { h, plural } from '../dom';
import { facts, link } from '../panel';
import { actions, allList, group, more, reasons, topList, verdict } from './brief';
import { bLink, methodChip, shapeBlock } from './common';

export function gateCard(app: App, gateId: string, endpointId: string | null): boolean {
  const idx = app.idx!, g = idx.gates.get(gateId);
  if (!g) return false;
  const city = idx.cities.get(g.cityId);
  const total = g.endpoints.reduce((a, e) => a + e.callers.length, 0);
  const idle = g.endpoints.filter((e) => !e.callers.length);
  const br = idx.bridgeOfGate(g);
  const bridge = !br ? 'bez mostu' : !br.toCityId ? 'pomost: API, którego nikt na mapie nie woła'
    : br.gateIds.length > 1 ? link(`${br.name} (wspólny most)`, () => app.select({ t: 'br', id: br.id }), 'Pokaż most') : `most na ${idx.cities.get(br.toCityId)?.name ?? 'drugi brzeg'}`;
  const wicket = (e: (typeof g.endpoints)[number]) => h('button', { class: 'wicket' + (e.id === endpointId ? ' on' : ''), type: 'button', 'aria-pressed': String(e.id === endpointId),
    onclick: () => app.select(e.id === endpointId ? { t: 'g', id: g.id } : { t: 'ep', id: e.id }, false) },
  methodChip(e.method), h('span', { class: 'mono w-path' }, e.path),
  h('span', { class: 'w-callers', title: 'liczba plików frontu, które wołają' }, e.callers.length ? `${e.callers.length} ${e.callers.length === 1 ? 'woła' : 'wołają'}` : 'nikt nie woła'));
  const sel = endpointId ? g.endpoints.find((e) => e.id === endpointId) : null;
  const content: (Node | null)[] = [];
  if (sel) {
    const routes = idx.routesOfEndpoint(sel.id);
    const shape = (sid: string | null) => { const s = sid ? idx.shapes.get(sid) : undefined; return s ? link(s.name, () => app.select({ t: 'sh', id: s.id }), `${s.name}: ${s.fields.length} pól`) : h('span', { class: 'muted' }, 'brak'); };
    const routeRow = (ri: number) => { const r = app.world!.routes[ri]; return h('span', null, link('List przewozowy', () => app.select({ t: 'r', id: r.id }), 'Otwórz list przewozowy'), ' · od ', bLink(app, r.fromBuildingId)); };
    content.push(
      verdict([methodChip(sel.method), ' ', h('span', { class: 'mono' }, sel.path)], sel.callers.length ? 'info' : 'warn'),
      reasons([
        sel.callers.length ? `Woła ${sel.callers.length} ${plural(sel.callers.length, 'plik', 'pliki', 'plików')} frontu` : 'Żaden plik frontu jej nie woła: martwy kontrakt albo woła ją ktoś spoza mapy',
        h('span', null, 'Żądanie: ', shape(sel.request), ' · odpowiedź: ', shape(sel.response)),
      ]),
      actions(h('button', { class: 'btn', type: 'button', onclick: () => app.select({ t: 'g', id: g.id }, false) }, '‹ Wszystkie furtki')),
      more(
        facts([['Funkcja', h('span', { class: 'mono' }, `${sel.function}()`)], ['Plik', bLink(app, g.buildingId)], ['Linia', String(sel.line)]]),
        h('div', { class: 'cargo-pair' }, shapeBlock(app, sel.request, 'Żądanie'), shapeBlock(app, sel.response, 'Odpowiedź')),
        group(`Wołający (${sel.callers.length})`, topList('Wołający', sel.callers, (id) => bLink(app, id)), allList('Wołający', sel.callers, (id) => bLink(app, id))),
        routes.length ? group(`Drogi (${routes.length})`, topList('Drogi', routes, routeRow), allList('Drogi', routes, routeRow)) : null));
  } else {
    content.push(
      verdict(`Brama · ${g.endpoints.length} ${plural(g.endpoints.length, 'furtka', 'furtki', 'furtek')}${idle.length ? ` · ${idle.length} bez wywołań` : ''}`, idle.length * 2 > g.endpoints.length ? 'warn' : 'info'),
      reasons([
        idle.length ? `${idle.length} z ${g.endpoints.length} furtek nikt na mapie nie woła` : null,
        total ? `${total} ${plural(total, 'wywołanie', 'wywołania', 'wywołań')} z frontu` : null,
      ]),
      topList('Furtki', g.endpoints, wicket, { score: (e) => e.callers.length, which: 'najczęściej wołane' }),
      more(
        facts([['Miasto', city?.name], ['Most', bridge], ['Obsługa', bLink(app, g.buildingId)]]),
        allList('Furtki', g.endpoints, wicket)));
  }
  app.panel.show('Brama', g.name, ...content);
  return true;
}
