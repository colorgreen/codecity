// Cargo panel of a street (one import, or imports bundled between two estates or into one building): how many
// imports and between whom, the first shapes on it; the imports, the shapes' fields and the props in "Więcej".
import type { App } from '../../app/app';
import { h, plural } from '../dom';
import { link } from '../panel';
import { allList, group, more, reasons, topList, verdict } from './brief';
import { aLink, bLink, shapeBlock, shapeChip } from './common';
import { KIND_INFO } from '../../logic/kinds';

const CARGO_BLOCKS = 12;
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
  const kind = to ? (KIND_INFO[to.kind] ?? KIND_INFO.other).name : '';
  const imp = `${count} ${plural(count, 'import', 'importy', 'importów')}`;
  const shapeRow = (sid: string) => { const sh = idx.shapes.get(sid); return h('span', null, sh ? shapeChip(sh.kind) : null, ' ', link(sh?.name ?? sid, () => app.select({ t: 'sh', id: sid }), sh ? `${sh.fields.length} pól` : undefined)); };
  const roadRow = (r: (typeof roads)[number]) => h('span', null, bLink(app, r.from), ' → ', bLink(app, r.to));
  const props = !bundle && to && (to.kind === 'component' || to.kind === 'hook' || to.kind === 'layout' || to.kind === 'page')
    ? group('Właściwości przekazywane do ' + to.name, !det ? h('p', { class: 'muted' }, 'Wczytuję…')
      : det.props.length ? h('table', { class: 'fields' }, h('tbody', null, ...det.props.map((p) => h('tr', null,
        h('td', { class: 'mono' }, p.name, p.optional ? h('span', { class: 'opt' }, '?') : null), h('td', { class: 'mono muted' }, p.type)))))
        : h('p', { class: 'muted' }, 'brak właściwości')) : null;
  app.panel.show(bundle ? 'Ulica osiedla · zbiór importów' : spoke ? 'Ulica · importy osiedla do jednego budynku' : 'Ulica · import',
    bundle ? `${idx.area(fromAreas[0])?.name ?? '?'} → ${idx.area(toAreas[0])?.name ?? '?'}`
      : spoke ? `${idx.area(idx.areaOf(first.from))?.name ?? '?'} → ${to?.name ?? '?'}` : `${idx.building(first.from)?.name ?? '?'} → ${to?.name ?? '?'}`,
    verdict(bundle ? `${imp} między osiedlami` : spoke ? `${imp} do: ${kind}` : `Import · ${SCOPE[first.scope] ?? first.scope}`, 'info'),
    reasons([
      bundle ? h('span', null, aLink(app, fromAreas[0]), ' → ', aLink(app, toAreas[0])) : spoke ? h('span', null, aLink(app, idx.areaOf(first.from)), ' → ', bLink(app, first.to))
        : h('span', null, bLink(app, first.from), ' → ', bLink(app, first.to)),
      cargo.length ? h('span', null, `Wspólne kształty (${cargo.length}): `, ...cargo.slice(0, 3).flatMap((c, i) => [i ? ', ' : '', shapeRow(c)]), cargo.length > 3 ? ' …' : '')
        : 'Bez wspólnego kształtu danych: ulica to samo wywołanie',
    ]),
    more(
      spoke ? group(`${bundle ? 'Importy' : 'Pliki tego osiedla'} (${roads.length})`, topList('Importy', roads, roadRow), allList('Importy', roads, roadRow)) : null,
      ...cargo.slice(0, CARGO_BLOCKS).map((c) => shapeBlock(app, c)),
      cargo.length > CARGO_BLOCKS ? allList('Pozostałe kształty', cargo.slice(CARGO_BLOCKS), shapeRow, 0) : null,
      props));
  return true;
}
