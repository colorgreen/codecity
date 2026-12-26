// Cargo panel of a street (an import, or a spoke of a shared building): which shapes travel on it with their fields,
// and the props the importing file passes when the target is a component.
import type { App } from '../../app/app';
import { h, plural } from '../dom';
import { facts, section } from '../panel';
import { aLink, bLink, shapeBlock } from './common';
import { KIND_INFO } from '../../logic/kinds';

const SCOPE: Record<string, string> = { area: 'w obrębie osiedla', city: 'między osiedlami', 'cross-city': 'między miastami' };

export function streetCard(app: App, id: string, ids?: string[]): boolean {
  const idx = app.idx!;
  const roads = (ids ?? [id]).map((r) => idx.roads.get(r)).filter((r): r is NonNullable<typeof r> => !!r);
  if (!roads.length) return false;
  const first = roads[0];
  const to = idx.building(first.to);
  const spoke = roads.length > 1;
  const cargo = [...new Set(roads.flatMap((r) => r.cargo ?? []))];
  const det = to ? app.details.get(to.id) : undefined;
  const content: (Node | null)[] = [
    facts(spoke
      ? [['Osiedle', aLink(app, idx.areaOf(first.from))], ['Do', bLink(app, first.to)], ['Importów', String(roads.length)]]
      : [['Importuje', bLink(app, first.from)], ['Importowany', bLink(app, first.to)], ['Zasięg', SCOPE[first.scope] ?? first.scope]]),
    spoke ? section('Pliki tego osiedla', h('ul', { class: 'links' }, ...roads.map((r) => h('li', null, bLink(app, r.from))))) : null,
    section(`Ładunek (${cargo.length})`, cargo.length ? h('div', { class: 'cargo-list' }, ...cargo.map((s) => shapeBlock(app, s)))
      : h('p', { class: 'muted' }, 'Obie strony nie używają wspólnego kształtu danych: ulica wiezie tylko wywołania.')),
  ];
  if (to && (to.kind === 'component' || to.kind === 'hook' || to.kind === 'layout' || to.kind === 'page')) {
    content.push(section('Właściwości przekazywane do ' + to.name, !det ? h('p', { class: 'muted' }, 'Wczytuję…')
      : det.props.length ? h('table', { class: 'fields' }, h('tbody', null, ...det.props.map((p) => h('tr', null,
        h('td', { class: 'mono' }, p.name, p.optional ? h('span', { class: 'opt' }, '?') : null), h('td', { class: 'mono muted' }, p.type)))))
        : h('p', { class: 'muted' }, 'brak właściwości')));
  }
  const kind = to ? (KIND_INFO[to.kind] ?? KIND_INFO.other).name : '';
  app.panel.show(spoke ? 'Szprycha · ulice osiedla do budynku wspólnego' : 'Ulica · import',
    spoke ? `${idx.area(idx.areaOf(first.from))?.name ?? '?'} → ${to?.name ?? '?'}` : `${idx.building(first.from)?.name ?? '?'} → ${to?.name ?? '?'}`,
    ...content, h('p', { class: 'muted small' }, `${roads.length} ${plural(roads.length, 'import', 'importy', 'importów')} do: ${kind}.`));
  return true;
}
