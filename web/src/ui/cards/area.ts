// Card of an estate (area): breadcrumb, sub-estates, buildings by role, the shared buildings it uses and the data
// shapes flowing in and out of it.
import type { App } from '../../app/app';
import { h, num, plural } from '../dom';
import { chip, facts, link, section } from '../panel';
import { aLink, bLink, shapeChip } from './common';
import { LEVEL_NAME_CAP, areaLevel } from '../../logic/areas';
import { KIND_INFO, KINDS } from '../../logic/kinds';
import { KIND_COLORS, toCss } from '../../logic/lens';
import { areaFlows, type ShapeFlow } from '../../logic/cargo';
import { flowsOfArea, flowTone, FLOW_COL } from '../../logic/flows';
import { flowTitle } from './flow';
import { shareCount, sharedUsedBy } from '../../logic/shared';
import { estateInsight } from './insight';

export function areaCard(app: App, id: string): boolean {
  const idx = app.idx!, tree = idx.tree, a = tree.area(id);
  if (!a) return false;
  const chain = tree.chain(id);
  const kids = tree.children(id);
  const all = tree.buildingsIn(id).map((b) => idx.building(b)!).filter(Boolean);
  const nloc = all.reduce((s, b) => s + b.nloc, 0);
  const content: (Node | null)[] = [
    chain.length > 1 ? h('p', { class: 'crumbs' }, ...chain.slice(0, -1).flatMap((c) => [aLink(app, c.id, c.name), ' › ']), h('b', null, a.name)) : null,
    h('p', { class: 'mono path-line' }, a.path || a.name),
    h('div', { class: 'chips' }, a.central ? chip('centrum miasta: wspólne budynki', 'central') : null,
      chip(idx.cities.get(a.cityId)?.name ?? a.cityId), a.moved ? chip('przestawione ręcznie') : null),
    app.move.available ? h('p', { class: 'move-row' }, h('button', { class: 'btn', type: 'button', onclick: () => app.move.start(a.id),
      title: 'Przestaw osiedle ręką w inne miejsce' }, 'Przenieś'),
      h('span', { class: 'muted small' }, a.parentId ? ' w obrębie osiedla nadrzędnego' : ' na swojej wyspie, po swojej stronie rzeki')) : null,
    facts([['Budynki', num(all.length)], ['Linie (NLOC)', num(nloc)], ['Pod-osiedla', kids.length ? String(kids.length) : 'brak'],
      ['Współdzielone tutaj', String(all.filter((b) => b.shared).length)]]),
  ];
  if (kids.length) content.push(section(`Pod-osiedla (${kids.length})`, h('ul', { class: 'links' }, ...kids.map((k) =>
    h('li', null, aLink(app, k.id, k.name), h('span', { class: 'muted' }, ` · ${k.buildings} ${plural(k.buildings, 'budynek', 'budynki', 'budynków')}`))))));
  const byKind = KINDS.map((k) => ({ k, list: all.filter((b) => b.kind === k) })).filter((g) => g.list.length);
  content.push(section('Budynki według roli', h('ul', { class: 'by-kind' }, ...byKind.map(({ k, list }) => h('li', null,
    h('span', { class: 'sw', style: `background:${toCss(KIND_COLORS[k])}` }), h('b', null, `${KIND_INFO[k].name} (${list.length})`),
    h('span', { class: 'muted' }, ' ' + KIND_INFO[k].role),
    h('ul', { class: 'links' }, ...list.slice(0, 12).map((b) => h('li', null, bLink(app, b.id, b.name),
      b.shared ? h('span', { class: 'chip shared-chip', title: 'budynek współdzielony' }, `wspólny · ${shareCount(b)}`) : null,
      b.areaId !== id ? h('span', { class: 'muted small' }, ' · ' + (tree.area(b.areaId)?.name ?? '')) : null)),
    list.length > 12 ? h('li', { class: 'muted' }, `i ${list.length - 12} więcej`) : null))))));
  const shared = sharedUsedBy(app.world!.buildings, tree, id);
  content.push(section(`Wspólne budynki, których używa (${shared.length})`, shared.length
    ? h('ul', { class: 'links' }, ...shared.map((b) => h('li', null, bLink(app, b.id, b.name),
      h('span', { class: 'muted' }, ` · ${tree.label(b.areaId)} · ${shareCount(b)} ${plural(shareCount(b), 'osiedle', 'osiedla', 'osiedli')}`))))
    : h('p', { class: 'muted' }, 'To osiedle nie korzysta z budynków współdzielonych spoza siebie.')));
  const flows = areaFlows(app.world!, idx.areaOf, tree, id);
  const flowList = (list: ShapeFlow[], empty: string) => list.length ? h('ul', { class: 'links shape-links' }, ...list.slice(0, 20).map((f) => {
    const s = idx.shapes.get(f.shapeId);
    return h('li', null, s ? shapeChip(s.kind) : null, ' ', link(s?.name ?? f.shapeId, () => app.select({ t: 'sh', id: f.shapeId })),
      h('span', { class: 'muted' }, ` · ${f.count}×`));
  })) : h('p', { class: 'muted' }, empty);
  content.push(section('Ładunki', h('h4', { class: 'sub in' }, 'Wjeżdżają do osiedla'), flowList(flows.inbound, 'nic nie wjeżdża'),
    h('h4', { class: 'sub out' }, 'Wyjeżdżają z osiedla'), flowList(flows.outbound, 'nic nie wyjeżdża'),
    h('p', { class: 'muted small' }, 'Ulice przez granicę osiedla są pokazane na mapie; kliknij ulicę, żeby zobaczyć jej ładunek.')));
  const fl = flowsOfArea(app.world!.flows, tree, id);
  if (fl.length) content.splice(4, 0, section(`Przepływy (${fl.length})`, h('ul', { class: 'links' }, ...fl.map((f) => h('li', null,
    h('span', { class: 'sw', style: `background:${toCss(FLOW_COL[flowTone(f.flags)])}` }),
    link(flowTitle(app, f), () => app.select({ t: 'fl', id: f.id })),
    h('span', { class: 'muted' }, ` · ${f.imports + f.calls}${f.flags.length ? ' · ' + f.flags.length + ' ' + plural(f.flags.length, 'flaga', 'flagi', 'flag') : ''}`))))));
  // a ranked estate opens with its reasons (level, score, parts, values) and the refactor order
  const ai = app.insights.byArea.get(id);
  if (ai) content.splice(3, 0, ...estateInsight(app, ai));
  else {
    const up = app.insights.estateOfArea(id);
    if (up && up.areaId !== id) content.splice(3, 0, h('p', { class: 'small' }, 'Należy do osiedla w rankingu: ', aLink(app, up.areaId)));
  }
  app.panel.show(LEVEL_NAME_CAP[areaLevel(a.depth)], a.name, ...content);
  return true;
}
