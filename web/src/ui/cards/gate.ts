// Gate card: the wickets (endpoints) with caller counts; a selected wicket lists its routes.
import type { App } from '../../app/app';
import { h } from '../dom';
import { facts, link, section } from '../panel';
import { bLink, methodChip, schemaBlock } from './common';

const SIDE: Record<string, string> = { N: 'północ', E: 'wschód', S: 'południe', W: 'zachód' };

export function gateCard(app: App, gateId: string, endpointId: string | null): boolean {
  const idx = app.idx!, g = idx.gates.get(gateId);
  if (!g) return false;
  const city = idx.cities.get(g.cityId);
  const total = g.endpoints.reduce((a, e) => a + e.callers.length, 0);
  const wickets = h('ul', { class: 'wickets' }, ...g.endpoints.map((e) => h('li', { class: e.id === endpointId ? 'on' : '' },
    h('button', { class: 'wicket', type: 'button', 'aria-pressed': String(e.id === endpointId),
      onclick: () => app.select(e.id === endpointId ? { t: 'g', id: g.id } : { t: 'ep', id: e.id }, false) },
    methodChip(e.method), h('span', { class: 'mono w-path' }, e.path),
    h('span', { class: 'w-callers', title: 'liczba wywołań z frontu' }, e.callers.length ? `${e.callers.length} ${e.callers.length === 1 ? 'woła' : 'wołają'}` : 'nikt nie woła')))));
  const content: (Node | null)[] = [
    facts([['Miasto', city?.name], ['Strona muru', SIDE[g.side]], ['Obsługa', bLink(app, g.buildingId)],
      ['Furtki', String(g.endpoints.length)], ['Wywołania', String(total)]]),
    section('Furtki (endpointy)', wickets),
  ];
  const sel = endpointId ? g.endpoints.find((e) => e.id === endpointId) : null;
  if (sel) {
    const routes = idx.routesOfEndpoint(sel.id);
    content.push(section(`${sel.method} ${sel.path}`,
      facts([['Funkcja', h('span', { class: 'mono' }, `${sel.function}()`)], ['Plik', bLink(app, g.buildingId)], ['Linia', String(sel.line)]]),
      h('div', { class: 'cargo-pair' }, schemaBlock(app, sel.request, 'Żądanie'), schemaBlock(app, sel.response, 'Odpowiedź')),
      h('h4', null, `Wołający (${sel.callers.length})`),
      sel.callers.length ? h('ul', { class: 'links' }, ...sel.callers.map((id) => h('li', null, bLink(app, id))))
        : h('p', { class: 'muted' }, 'Żaden plik frontu nie woła tej furtki.'),
      h('h4', null, `Drogi (${routes.length})`),
      routes.length ? h('ul', { class: 'links' }, ...routes.map((ri) => {
        const r = app.world!.routes[ri];
        return h('li', null, link('List przewozowy', () => app.select({ t: 'r', id: r.id }), 'Otwórz list przewozowy'), ' · od ',
          bLink(app, r.fromBuildingId));
      })) : h('p', { class: 'muted' }, 'Brak narysowanych dróg do tej furtki.')));
  } else {
    content.push(h('p', { class: 'muted' }, 'Wybierz furtkę, żeby zobaczyć jej drogi i ładunek.'));
  }
  app.panel.show('Brama', g.name, ...content);
  return true;
}
