// Card of a flow: all imports and calls from one estate (or city) to another. The tone and count, each flag explained
// in one plain sentence, the owner's decision and the streets on demand; ends, cargo, files and calls in "Więcej".
import type { App } from '../../app/app';
import { h, num, plural } from '../dom';
import { facts, link } from '../panel';
import { actions, allList, group, more, reasons, topList, verdict } from './brief';
import { aLink, bLink, methodChip, shapeLinks } from './common';
import { FLAG_LABEL, FLAG_WHY, FLOW_COL, FLOW_TONE_LABEL, flowTone } from '../../logic/flows';
import { toCss } from '../../logic/lens';
import { flowSide, routesOfFlowIdx, streetItems } from '../../app/sceneSync';
import type { Flow } from '../../types';
import { icon } from '../icons';

export function flowEnd(app: App, areaId: string | null, cityId: string): string {
  return areaId ? app.idx!.tree.label(areaId) || areaId : app.idx!.cities.get(cityId)?.name ?? cityId;
}

export function flowTitle(app: App, f: Flow): string {
  const short = (a: string | null, c: string) => (a ? app.idx!.area(a)?.name ?? a : app.idx!.cities.get(c)?.name ?? c);
  return `${short(f.fromAreaId, f.fromCityId)} → ${short(f.toAreaId, f.toCityId)}`;
}

export function flowCard(app: App, id: string): boolean {
  const idx = app.idx!, world = app.world!, f = world.flows.find((x) => x.id === id);
  if (!f) return false;
  const tone = flowTone(f.flags);
  const side = flowSide(app);
  const end = (areaId: string | null, cityId: string) => (areaId ? aLink(app, areaId) : h('span', null, idx.cities.get(cityId)?.name ?? cityId));
  const routes = routesOfFlowIdx(app, f).map((i) => world.routes[i]);
  const imports = world.roads.filter((r) => side(f.fromAreaId, f.fromCityId, r.from) && side(f.toAreaId, f.toCityId, r.to));
  const back = (f.reverse ? world.flows.find((x) => x.id === f.reverse!.flowId) : undefined)
    ?? world.flows.find((x) => x.fromAreaId === f.toAreaId && x.toAreaId === f.fromAreaId && x.fromCityId === f.toCityId && x.toCityId === f.fromCityId);
  const shown = app.flowStreets === f.id;
  const streets = shown ? streetItems(app, { t: 'fl', id: f.id }, app.streetLoader.value ?? []) : [];
  const streetRow = (st: (typeof streets)[number]) => h('span', null,
    link(streetLabel(app, st.roadIds), () => app.select({ t: 'st', id: st.roadIds[0], ids: st.roadIds.length > 1 ? st.roadIds : undefined })),
    h('span', { class: 'muted' }, ` · ${st.count} ${plural(st.count, 'import', 'importy', 'importów')}`));
  const fileRow = (r: (typeof imports)[number]) => h('span', null, bLink(app, r.from, idx.building(r.from)?.name), ' → ', bLink(app, r.to, idx.building(r.to)?.name));
  const callRow = (r: (typeof routes)[number]) => {
    const e = idx.endpoints.get(r.endpointId);
    return h('span', null, e ? methodChip(e.ep.method) : null, ' ', link(e ? e.ep.path : r.id, () => app.select({ t: 'r', id: r.id })),
      h('span', { class: 'muted' }, ' od ', bLink(app, r.fromBuildingId, idx.building(r.fromBuildingId)?.name)));
  };
  const count = [f.imports ? `${num(f.imports)} ${plural(f.imports, 'import', 'importy', 'importów')}` : '', f.calls ? `${num(f.calls)} ${plural(f.calls, 'wywołanie', 'wywołania', 'wywołań')}` : ''].filter(Boolean).join(', ');
  const content: (Node | null)[] = [
    verdict([h('span', { class: 'chip flow-tone', style: `background:${toCss(FLOW_COL[tone])};color:#fff` }, FLOW_TONE_LABEL[tone]), ' ', count], tone === 'bad' ? 'bad' : tone === 'clean' ? 'ok' : 'warn'),
    reasons(f.flags.length ? f.flags.map((x) => h('span', null, h('b', null, FLAG_LABEL[x] + ': '), FLAG_WHY[x])) : ['Czysta zależność: biegnie w jedną stronę i nie łamie warstw.']),
    ruleBlock(app, f),
    f.imports ? actions(h('button', { class: 'btn', type: 'button', disabled: shown && app.streetLoader.pending, onclick: () => app.showFlowStreets(f.id),
      title: 'Pokazuje, które budynki tworzą tę zależność' }, shown ? (app.streetLoader.pending ? 'Wczytuję ulice…' : 'Ulice pokazane na mapie') : 'Pokaż ulice na mapie')) : null,
    shown && !app.streetLoader.pending ? (streets.length ? topList('Ulice', streets, streetRow, { score: (x) => x.count, which: 'najgęstsze' })
      : h('p', { class: 'muted small' }, 'Serwer nie zwrócił przyłączy dla tej zależności.')) : null,
    more(
      facts([['Z', end(f.fromAreaId, f.fromCityId)], ['Do', end(f.toAreaId, f.toCityId)],
        ['Importy', num(f.imports)], ['Wywołania endpointów', num(f.calls)],
        ['Miasta', f.fromCityId === f.toCityId ? idx.cities.get(f.fromCityId)?.name : `${idx.cities.get(f.fromCityId)?.name ?? f.fromCityId} → ${idx.cities.get(f.toCityId)?.name ?? f.toCityId}`]]),
      f.wiring > 0 ? h('p', { class: 'muted small' }, `w tym ${f.wiring} ${plural(f.wiring, 'import', 'importy', 'importów')} pliku startowego (okablowanie — nie liczą się jako splątanie)`) : null,
      back ? h('p', { class: 'small' }, 'Przeciwny kierunek: ', link(`${flowTitle(app, back)} (${back.imports + back.calls})`, () => app.select({ t: 'fl', id: back.id }), 'Zależność w przeciwną stronę')) : null,
      f.cargo.length ? group(`Wspólne kształty danych (${f.cargo.length})`, shapeLinks(app, f.cargo, '')) : null,
      shown ? allList('Ulice', streets, streetRow) : null,
      imports.length ? group(`Pliki (${imports.length})`, topList('Pliki', imports, fileRow), allList('Pliki', imports, fileRow)) : null,
      routes.length ? group(`Wywołania (${routes.length})`, topList('Wywołania', routes, callRow), allList('Wywołania', routes, callRow)) : null),
  ];
  app.panel.show('Zależność', flowTitle(app, f), ...content);
  return true;
}

/** The owner's decision about this direction: allow or forbid it (with a note), or undo the decision. */
export function ruleBlock(app: App, f: Flow): HTMLElement | null {
  if (!f.fromAreaId || !f.toAreaId || !app.plan.available) return null;
  const rule = app.plan.rule(f);
  const busy = app.plan.busy;
  if (rule) {
    const live = rule.verdict === 'forbid';
    return h('div', { class: 'rule-box r-' + rule.verdict },
      h('p', { class: 'rule-state' }, h('span', { class: 'ico-wrap', html: icon(live ? 'barrier' : 'seal') }),
        h('b', null, live ? 'Zakazałeś tego kierunku' : 'Dopuściłeś ten kierunek'),
        rule.createdAt ? h('span', { class: 'muted' }, ' · ' + new Date(rule.createdAt).toLocaleDateString('pl-PL', { day: 'numeric', month: 'short' })) : null),
      rule.note ? h('p', { class: 'rule-note' }, '„' + rule.note + '”') : null,
      h('p', { class: 'muted small' }, live ? `Dopóki ta zależność istnieje (${f.imports} ${plural(f.imports, 'import', 'importy', 'importów')}), jest naruszeniem: liczy się podwójnie i wraca w obchodzie.`
        : 'Ten kierunek nie liczy się już jako podejrzany w wynikach, rankingu i obchodzie.'),
      h('div', { class: 'row-btns' }, h('button', { class: 'btn small', type: 'button', disabled: busy, onclick: () => void app.plan.undo(f) }, 'Cofnij decyzję')));
  }
  const note = h('input', { class: 'rule-in', type: 'text', maxlength: '200', placeholder: 'Notatka (opcjonalnie)', 'aria-label': 'Notatka do decyzji' }) as HTMLInputElement;
  return h('div', { class: 'rule-box' + (f.flags.length ? ' ask' : '') },
    h('p', { class: 'rule-q' }, h('b', null, f.flags.length ? 'Twoja decyzja o tym kierunku' : 'Plan zagospodarowania'),
      h('span', { class: 'muted small' }, ' · raz, na stałe: pytanie nie wróci')),
    note,
    h('div', { class: 'row-btns' },
      h('button', { class: 'btn small allow local-only', type: 'button', disabled: busy, onclick: () => void app.plan.decide(f, 'allow', note.value) }, h('span', { class: 'ico-wrap', html: icon('seal') }), 'Dopuszczam'),
      h('button', { class: 'btn small primary local-only', type: 'button', disabled: busy, onclick: () => void app.plan.decide(f, 'forbid', note.value) }, h('span', { class: 'ico-wrap', html: icon('barrier') }), 'Zakazuję')));
}

function streetLabel(app: App, roadIds: string[]): string {
  const idx = app.idx!;
  const roads = roadIds.map((id) => idx.roads.get(id)).filter((r): r is NonNullable<typeof r> => !!r);
  if (!roads.length) return '?';
  const froms = new Set(roads.map((r) => r.from)), tos = new Set(roads.map((r) => r.to));
  const one = (ids: Set<string>, pick: string) => (ids.size === 1 ? idx.building(pick)?.name ?? pick : idx.area(idx.areaOf(pick))?.name ?? '?');
  return `${one(froms, roads[0].from)} → ${one(tos, roads[0].to)}`;
}
