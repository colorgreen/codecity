// Card of an estate (area): its state (the ranking's level, score and up to three reasons, or what is flagged in it),
// how embedded it is in one line, "Zleć refaktor" and "Przenieś"; the breadcrumb, values, smells, dependencies, PRs, sub-estates, buildings by role,
// shared buildings and data shapes crossing its border wait in "Więcej".
import type { App } from '../../app/app';
import { h, num, plural } from '../dom';
import { chip, facts, link } from '../panel';
import { aLink, bLink, shapeChip } from './common';
import { LEVEL_NAME_CAP, areaLevel } from '../../logic/areas';
import { KIND_INFO, KINDS } from '../../logic/kinds';
import { KIND_COLORS, toCss } from '../../logic/lens';
import { areaFlows, type ShapeFlow } from '../../logic/cargo';
import { flowsOfArea, flowTone, FLOW_COL } from '../../logic/flows';
import { flowTitle } from './flow';
import { shareCount, sharedUsedBy } from '../../logic/shared';
import { estateInsight } from './insight';
import { actions, allList, askButton, button, group, more, reasons, topList, verdict } from './brief';
import { boundaryFacts, boundarySentence } from '../../logic/boundary';
import { splitAction } from './split';
import { expandAction } from './expand';
import { estateWeb, webSentence } from '../../logic/web';

export function areaCard(app: App, id: string): boolean {
  const idx = app.idx!, tree = idx.tree, a = tree.area(id);
  if (!a) return false;
  const chain = tree.chain(id);
  const kids = tree.children(id);
  const all = tree.buildingsIn(id).map((b) => idx.building(b)!).filter(Boolean);
  const nloc = all.reduce((s, b) => s + b.nloc, 0);
  const fl = flowsOfArea(app.world!.flows, tree, id);
  const flagged = fl.filter((f) => f.flags.length);
  const ai = app.insights.byArea.get(id);
  const up = ai ? null : app.insights.estateOfArea(id);
  const smells = app.world!.smells.filter((s) => s.buildingIds.some((b) => tree.contains(id, idx.areaOf(b))) || s.areaIds.some((x) => tree.contains(id, x)));
  const ins = ai ? estateInsight(app, ai) : null;
  const move = app.move.available ? h('button', { class: 'btn local-only', type: 'button', onclick: () => app.move.start(a.id),
    title: a.parentId ? 'Przestaw osiedle ręką w obrębie osiedla nadrzędnego' : 'Przestaw osiedle ręką na jego wyspie, po jego stronie rzeki' }, 'Przenieś') : null;
  // an estate outside the ranking: what is flagged in it, compared with what it holds
  const bad = smells.filter((s) => s.severity === 'bad').length;
  const own = ins ? null : [
    verdict(`${LEVEL_NAME_CAP[areaLevel(a.depth)]} · ${bad || flagged.length ? 'do uwagi' : 'bez uwag'}`, bad || flagged.length ? 'warn' : 'ok'),
    reasons([
      up && up.areaId !== id ? h('span', null, 'Należy do osiedla w rankingu: ', aLink(app, up.areaId)) : null,
      flagged.length ? `${flagged.length} z ${fl.length} ${plural(fl.length, 'zależności', 'zależności', 'zależności')} z flagą (cykl, w górę warstw…)` : null,
      smells.length ? `${smells.length} ${plural(smells.length, 'zapach', 'zapachy', 'zapachów')} kodu w ${all.length} ${plural(all.length, 'pliku', 'plikach', 'plikach')}${bad ? `, ${bad} ${plural(bad, 'poważny', 'poważne', 'poważnych')}` : ''}` : null,
    ]),
  ];
  const byKind = KINDS.map((k) => ({ k, list: all.filter((b) => b.kind === k) })).filter((g) => g.list.length);
  const shared = sharedUsedBy(app.world!.buildings, tree, id);
  const flows = areaFlows(app.world!, idx.areaOf, tree, id);
  const shapeRow = (f: ShapeFlow) => { const s = idx.shapes.get(f.shapeId); return h('span', null, s ? shapeChip(s.kind) : null, ' ', link(s?.name ?? f.shapeId, () => app.select({ t: 'sh', id: f.shapeId })), h('span', { class: 'muted' }, ` · ${f.count}×`)); };
  const flowRow = (f: (typeof fl)[number]) => h('span', null, h('span', { class: 'sw', style: `background:${toCss(FLOW_COL[flowTone(f.flags)])}` }),
    link(flowTitle(app, f), () => app.select({ t: 'fl', id: f.id })),
    h('span', { class: 'muted' }, ` · ${f.imports + f.calls}${f.flags.length ? ' · ' + f.flags.length + ' ' + plural(f.flags.length, 'flaga', 'flagi', 'flag') : ''}`));
  const byFlags = (f: (typeof fl)[number]) => f.flags.length * 1000 + f.imports + f.calls;
  // its boundary in one line (a wall, or how open it is); a click lights its entrances
  const bs = boundarySentence(a.boundary);
  const lit = app.boundaryFocus === a.id;
  const bLine = bs ? h('p', { class: 'boundary-line' + (a.boundary!.sealed ? ' sealed' : '') + (lit ? ' on' : '') },
    link(bs, () => app.toggleBoundary(a.id), lit ? 'Zgaś wejścia' : 'Pokaż wejścia z zewnątrz na mapie')) : null;
  // how embedded it is: the ends of its web on the map
  const web = estateWeb(a.id, app.world!.roads, tree, idx.areaOf, (b) => idx.building(b)?.kind === 'entry');
  const ws = webSentence({ out: web.out.size, in: web.in.size, both: web.both.size });
  const wLine = ws ? h('p', { class: 'web-line' + (web.both.size ? ' both' : ''), title: 'Osiedla, z którymi łączą je importy (bez pliku startowego, który tylko składa aplikację)' }, ws) : null;
  const head = ins ? [ins.head, bLine, wLine, ins.why] : [own![0], bLine, wLine, ...own!.slice(1)];
  const [splitBtn, splitErr] = splitAction(app, a.id, a.path, all.length);
  const [expandBtn, expandLine] = expandAction(app, a);
  const content: (Node | null)[] = [
    ...head, expandLine,
    actions(ins?.action, expandBtn, splitBtn, move, askButton(app)), splitErr,
    more(
      h('p', { class: 'crumbs' }, ...chain.slice(0, -1).flatMap((c) => [aLink(app, c.id, c.name), ' › ']), h('b', null, a.name), h('span', { class: 'muted mono' }, '  ' + (a.path || ''))),
      h('div', { class: 'chips' }, a.central ? chip('centrum miasta: wspólne budynki', 'central') : null, chip(idx.cities.get(a.cityId)?.name ?? a.cityId), a.moved ? chip('przestawione ręcznie') : null),
      a.moved && app.move.canReset ? actions(button('Przywróć położenie z planu', () => void app.move.restore(a.id),
        { title: 'Zapomnij ręczne położenie: osiedle wraca tam, gdzie postawił je planista' })) : null,
      ...(ins?.more ?? []),
      fl.length ? group(`Zależności (${fl.length})`, topList('Zależności', fl, flowRow, { score: byFlags, which: 'najgorsze' }), allList('Zależności', fl, flowRow)) : null,
      a.boundary ? group('Granica', facts(boundaryFacts(a.boundary)),
        a.boundary.entrances.length ? topList('Wejścia z zewnątrz', a.boundary.entrances, (id) => bLink(app, id)) : null,
        allList('Wejścia z zewnątrz', a.boundary.entrances, (id) => bLink(app, id))) : null,
      group('Zawartość', facts([['Budynki', num(all.length)], ['Linie (NLOC)', num(nloc)], ['Pod-osiedla', kids.length ? String(kids.length) : null],
        ['Współdzielone tutaj', all.filter((b) => b.shared).length ? String(all.filter((b) => b.shared).length) : null]])),
      kids.length ? group(`Pod-osiedla (${kids.length})`, h('ul', { class: 'links' }, ...kids.map((k) => h('li', null, aLink(app, k.id, k.name), h('span', { class: 'muted' }, ` · ${k.buildings} ${plural(k.buildings, 'budynek', 'budynki', 'budynków')}`))))) : null,
      group('Budynki według roli', h('ul', { class: 'by-kind' }, ...byKind.map(({ k, list }) => h('li', null,
        h('span', { class: 'sw', style: `background:${toCss(KIND_COLORS[k])}` }), h('b', null, `${KIND_INFO[k].name} (${list.length})`)))),
        ...byKind.map(({ k, list }) => allList(KIND_INFO[k].name, list, (b) => bLink(app, b.id, b.name), 0))),
      shared.length ? group(`Wspólne budynki, których używa (${shared.length})`, topList('Wspólne', shared, (b) => bLink(app, b.id, b.name), { score: (b) => shareCount(b), which: 'najszerzej używane' }),
        allList('Wspólne budynki', shared, (b) => bLink(app, b.id, b.name))) : null,
      flows.inbound.length || flows.outbound.length ? group('Kształty danych przez granicę',
        topList('Wjeżdżają', flows.inbound, shapeRow, { which: 'najczęstsze', score: (f) => f.count }), allList('Wjeżdżają', flows.inbound, shapeRow),
        topList('Wyjeżdżają', flows.outbound, shapeRow, { which: 'najczęstsze', score: (f) => f.count }), allList('Wyjeżdżają', flows.outbound, shapeRow)) : null),
  ];
  app.panel.show(LEVEL_NAME_CAP[areaLevel(a.depth)], a.name, ...content);
  return true;
}
