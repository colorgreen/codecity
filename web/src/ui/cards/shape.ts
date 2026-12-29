// Card of a data shape (entity, schema or type): kind and fields in one line, how widely it is used against the
// other shapes (and its lineage in Ruch), "Pokaż na mapie"; writers, readers, users, endpoints, streets and the
// field table wait in "Więcej" (the map already highlights all of it while selected).
import type { App } from '../../app/app';
import { h, plural } from '../dom';
import { facts, link } from '../panel';
import { bLink, fieldTable, fieldsBrief, methodChip, SHAPE_KIND } from './common';
import { actions, allList, assessButton, group, more, reasons, topList, verdict } from './brief';
import { shapeBrief } from '../../logic/brief';
import { lineageCaption, lineageOf } from '../../logic/traffic';
import { COL } from '../../app/sceneSync';
import { toCss } from '../../logic/lens';
import { shapeTraffic } from '../../logic/cargo';
import { flyToSel } from '../../app/camera';
import { lineageBlock } from './traffic';

export function shapeCard(app: App, id: string): boolean {
  const idx = app.idx!, s = idx.shapes.get(id);
  if (!s) return false;
  const sw = (c: number) => h('span', { class: 'sw ring', style: `background:${toCss(c)}` });
  const t = shapeTraffic(app.world!, [id]);
  const eps = app.world!.gates.flatMap((g) => g.endpoints.filter((e) => e.request === id || e.response === id)
    .map((e) => ({ e, role: e.request === id ? 'żądanie' : 'odpowiedź' })));
  const others = s.users.filter((u) => !s.writers.includes(u) && !s.readers.includes(u));
  const estates = new Set(s.users.map((u) => idx.tree.district(idx.areaOf(u))?.id ?? idx.areaOf(u))).size;
  const brief = shapeBrief(s, app.world!.shapes, estates);
  const ruch = app.shown === 'ruch';
  const caption = ruch ? lineageCaption(s.name, lineageOf(app.world!.traffic, id)) : null;
  const bRow = (bid: string) => bLink(app, bid);
  const epRow = ({ e, role }: (typeof eps)[number]) => h('span', null, methodChip(e.method), ' ', link(e.path, () => app.select({ t: 'ep', id: e.id })), h('span', { class: 'muted' }, ' · ' + role));
  const roadRow = (rid: string) => { const r = idx.roads.get(rid)!; return link(`${idx.building(r.from)?.name ?? r.from} → ${idx.building(r.to)?.name ?? r.to}`, () => app.select({ t: 'st', id: rid })); };
  const content: (Node | null)[] = [
    verdict([`${SHAPE_KIND[s.kind] ?? s.kind} · `, fieldsBrief(s)], brief.tone),
    reasons([caption, ...brief.reasons]),
    actions(h('button', { class: 'btn primary', type: 'button', title: 'Użytkownicy w pierścieniach, drogi z tym kształtem podświetlone', onclick: () => flyToSel(app, { t: 'sh', id }) }, 'Pokaż na mapie'),
      assessButton(app, s.file, { kind: 'entity', path: s.file, symbol: s.name, line: s.line })),
    more(
      ruch ? lineageBlock(app, id) : null,
      facts([['Zdefiniowany w', h('span', { class: 'mono' }, s.file + (s.line ? ':' + s.line : ''))],
        ['Plik', idx.building(buildingOfFile(app, s.file)) ? bLink(app, buildingOfFile(app, s.file)) : h('span', { class: 'muted' }, 'plik tylko z danymi (bez budynku)')],
        ['Jeździ', t.routes.length || t.roads.length ? `${t.routes.length} ${plural(t.routes.length, 'droga', 'drogi', 'dróg')} przez bramy, ${t.roads.length} ${plural(t.roads.length, 'ulica', 'ulice', 'ulic')}` : null]]),
      s.kind === 'entity' ? group(`Piszą (${s.writers.length})`, h('p', { class: 'legend-line' }, sw(COL.writer), ' pomarańczowy pierścień'), topList('Piszą', s.writers, bRow), allList('Piszą', s.writers, bRow)) : null,
      s.kind === 'entity' ? group(`Czytają (${s.readers.length})`, h('p', { class: 'legend-line' }, sw(COL.reader), ' niebieski pierścień'), topList('Czytają', s.readers, bRow), allList('Czytają', s.readers, bRow)) : null,
      group(s.kind === 'entity' ? `Inni użytkownicy (${others.length})` : `Używają (${s.users.length})`, h('p', { class: 'legend-line' }, sw(COL.user), ' fioletowy pierścień'),
        topList('Używają', s.kind === 'entity' ? others : s.users, bRow), allList('Używają', s.kind === 'entity' ? others : s.users, bRow)),
      eps.length ? group(`Jeździ przez furtki (${eps.length})`, topList('Furtki', eps, epRow), allList('Furtki', eps, epRow)) : null,
      t.roads.length && !ruch ? group(`Ulice z tym kształtem (${t.roads.length})`, topList('Ulice', t.roads, roadRow), allList('Ulice', t.roads, roadRow)) : null,
      group('Pola', fieldTable(s))),
  ];
  app.panel.show(`Ładunek · ${SHAPE_KIND[s.kind] ?? s.kind}`, s.name, ...content);
  return true;
}

function buildingOfFile(app: App, file: string): string | undefined {
  return app.world!.buildings.find((b) => b.path === file)?.id;
}
