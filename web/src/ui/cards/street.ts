// Cargo panel of a street (one import, or imports bundled between two estates or into one building): how many
// imports, which shapes travel on it with their fields, and the props the importing file passes to a component.
import type { App } from '../../app/app';
import { h, plural } from '../dom';
import { facts, section } from '../panel';
import { aLink, bLink, shapeBlock, shapeLinks } from './common';
import { KIND_INFO } from '../../logic/kinds';

const BUNDLE_LIST = 30, CARGO_BLOCKS = 12;
const SCOPE: Record<string, string> = { area: 'w obrębie osiedla', city: 'między osiedlami', 'cross-city': 'między miastami' };

export function streetCard(app: App, id: string, ids?: string[]): boolean {
  const idx = app.idx!;
  const roads = (ids ?? [id]).map((r) => idx.roads.get(r)).filter((r): r is NonNullable<typeof r> => !!r);
  if (!roads.length) return false;
  const first = roads[0];
  const to = idx.building(first.to);
  const spoke = roads.length > 1;
  // a big estate's border folds into one street per neighbour: many importers and many targets
  const bundle = spoke && new Set(roads.map((r) => r.to)).size > 1;
  const fromAreas = [...new Set(roads.map((r) => idx.areaOf(r.from)))];
  const toAreas = [...new Set(roads.map((r) => idx.areaOf(r.to)))];
  // the server's street (routed and bundled) knows the count and the most frequent cargo
  const street = (app.streetLoader.value ?? []).find((s) => s.roadIds.includes(id) && (!ids || s.roadIds.length === ids.length));
  const own = [...new Set(roads.flatMap((r) => r.cargo ?? []))];
  const cargo = street?.cargo.length ? [...street.cargo, ...own.filter((c) => !street.cargo.includes(c))] : own;
  const count = street?.count ?? roads.length;
  const det = to ? app.details.get(to.id) : undefined;
  const content: (Node | null)[] = [
    facts(bundle
      ? [['Z osiedla', aLink(app, fromAreas[0])], ['Do osiedla', aLink(app, toAreas[0])], ['Importów', String(count)]]
      : spoke
      ? [['Osiedle', aLink(app, idx.areaOf(first.from))], ['Do', bLink(app, first.to)], ['Importów', String(count)]]
      : [['Importuje', bLink(app, first.from)], ['Importowany', bLink(app, first.to)], ['Zasięg', SCOPE[first.scope] ?? first.scope]]),
    bundle ? section(`Importy (${roads.length})`, h('ul', { class: 'links' }, ...roads.slice(0, BUNDLE_LIST).map((r) => h('li', null, bLink(app, r.from), ' → ', bLink(app, r.to))),
      roads.length > BUNDLE_LIST ? h('li', { class: 'muted' }, `i ${roads.length - BUNDLE_LIST} więcej`) : null))
      : spoke ? section('Pliki tego osiedla', h('ul', { class: 'links' }, ...roads.map((r) => h('li', null, bLink(app, r.from))))) : null,
    section(`Ładunek (${cargo.length})`, cargo.length ? h('div', { class: 'cargo-list' }, ...cargo.slice(0, CARGO_BLOCKS).map((s) => shapeBlock(app, s)),
      cargo.length > CARGO_BLOCKS ? h('p', { class: 'muted small' }, `i ${cargo.length - CARGO_BLOCKS} więcej:`) : null,
      cargo.length > CARGO_BLOCKS ? shapeLinks(app, cargo.slice(CARGO_BLOCKS)) : null)
      : h('p', { class: 'muted' }, 'Obie strony nie używają wspólnego kształtu danych: ulica wiezie tylko wywołania.')),
  ];
  if (!bundle && to && (to.kind === 'component' || to.kind === 'hook' || to.kind === 'layout' || to.kind === 'page')) {
    content.push(section('Właściwości przekazywane do ' + to.name, !det ? h('p', { class: 'muted' }, 'Wczytuję…')
      : det.props.length ? h('table', { class: 'fields' }, h('tbody', null, ...det.props.map((p) => h('tr', null,
        h('td', { class: 'mono' }, p.name, p.optional ? h('span', { class: 'opt' }, '?') : null), h('td', { class: 'mono muted' }, p.type)))))
        : h('p', { class: 'muted' }, 'brak właściwości')));
  }
  const kind = to ? (KIND_INFO[to.kind] ?? KIND_INFO.other).name : '';
  app.panel.show(bundle ? 'Ulica osiedla · zbiór importów' : spoke ? 'Ulica · importy osiedla do jednego budynku' : 'Ulica · import',
    bundle ? `${idx.area(fromAreas[0])?.name ?? '?'} → ${idx.area(toAreas[0])?.name ?? '?'}`
      : spoke ? `${idx.area(idx.areaOf(first.from))?.name ?? '?'} → ${to?.name ?? '?'}` : `${idx.building(first.from)?.name ?? '?'} → ${to?.name ?? '?'}`,
    ...content, h('p', { class: 'muted small' }, bundle ? `${count} ${plural(count, 'import', 'importy', 'importów')} między osiedlami, jedną ulicą.` : `${count} ${plural(count, 'import', 'importy', 'importów')} do: ${kind}.`));
  return true;
}
