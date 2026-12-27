// Cards of the turn: the current build step, the list of findings (with "Poza mapą") and bubble groups.
import type { App } from '../../app/app';
import type { Change, TurnEvent } from '../../types';
import { h, plural } from '../dom';
import { link, section } from '../panel';
import { icon } from '../icons';
import { changeLegend, changeRow, shapeBlock } from './common';
import { agentBlock } from './agent';
import { splitEvents } from '../../logic/turnRules';

const LAYER: Record<string, string> = { data: 'dane', logic: 'logika', api: 'API', ui: 'interfejs', tests: 'testy', other: 'inne' };
const DEC: Record<string, string> = { fix: 'ekipa', defer: 'remont', accept: 'przyjęte' };

/** The whole PR at once: the colour legend and every change on the map, step by step. */
function wholeCard(app: App): void {
  const t = app.turnCtl.turn!;
  const placed = (c: Change) => !!(c.buildingId && app.idx!.building(c.buildingId)) || !!c.site;
  const all = t.steps.flatMap((s) => s.changes);
  const off = all.filter((c) => !placed(c));
  app.panel.show(`Budowa · cały PR · ${t.steps.length} ${plural(t.steps.length, 'krok', 'kroki', 'kroków')}`, t.pr.title,
    agentBlock(app, t),
    t.review ? h('p', { class: 'muted small' }, 'Review: ' + t.review.summary) : null,
    section('Kolory zmian w całym PR', changeLegend(all),
      h('p', { class: 'muted small' }, 'Cały ślad PR naraz. Niebieski: zmieniony, zielony: nowy, czerwony: usunięty, żółty: przeniesiony. Pliki bez budynku stoją jako półprzezroczyste duchy; reszta miasta jest przygaszona. „Krok 1” prowadzi przez budowę po kolei.')),
    ...t.steps.map((s, k) => {
      const onMap = s.changes.filter(placed);
      return section(`${k + 1}. ${s.title}`, onMap.length ? h('ul', { class: 'changes' }, ...onMap.map((c) => changeRow(app, c)))
        : h('p', { class: 'muted small' }, s.changes.length ? 'tylko ładunki albo pliki bez miejsca na mapie' : 'brak zmian'),
      h('p', null, link('Pokaż ten krok', () => app.turnCtl.setStep(k), s.title)));
    }),
    off.length ? section(`Zmiany bez miejsca na mapie (${off.length})`, h('ul', { class: 'changes' }, ...off.map((c) => changeRow(app, c)))) : null);
}

export function stepCard(app: App): void {
  if (app.turnCtl.whole) { wholeCard(app); return; }
  const t = app.turnCtl.turn!, i = app.turnCtl.step, st = t.steps[i];
  if (!st) { app.panel.show('Budowa', 'Brak kroków budowy', h('p', { class: 'muted' }, 'Ten pull request nie ma zmian do pokazania.')); return; }
  const placed = (c: Change) => !!(c.buildingId && app.idx!.building(c.buildingId)) || !!c.site;
  const onMap = st.changes.filter(placed);
  const cargo = st.changes.filter((c) => !placed(c) && c.shapeIds?.length);
  const offMap = st.changes.filter((c) => !placed(c) && !c.shapeIds?.length);
  const shapes = [...new Set(st.changes.flatMap((c) => c.shapeIds ?? []))];
  app.panel.show(`Budowa · krok ${i + 1} z ${t.steps.length} · warstwa: ${LAYER[st.layer] ?? st.layer}`, st.title,
    i === 0 ? agentBlock(app, t) : null,
    t.review ? h('p', { class: 'muted small' }, 'Review: ' + t.review.summary) : null,
    shapes.length ? section(`Zmiany ładunków (${shapes.length})`,
      h('p', { class: 'muted small' }, 'Kształty danych zmienione w tym kroku; drogi i ulice, które je wiozą, są podświetlone na mapie.'),
      cargo.length ? h('ul', { class: 'changes' }, ...cargo.map((c) => changeRow(app, c))) : null,
      ...shapes.map((sid) => shapeBlock(app, sid))) : null,
    section('Kolory zmian w całym PR', changeLegend(t.steps.flatMap((s) => s.changes)),
      h('p', { class: 'muted small' }, 'Niebieski: zmieniony, zielony: nowy, czerwony: usunięty, żółty: przeniesiony. Pliki bez budynku stoją jako półprzezroczyste duchy; reszta miasta jest przygaszona.')),
    section('Zmiany na mapie', onMap.length ? h('ul', { class: 'changes' }, ...onMap.map((c) => changeRow(app, c))) : h('p', { class: 'muted' }, shapes.length ? 'brak: ten krok zmienia tylko ładunki' : 'brak')),
    offMap.length ? section('Zmiany bez budynku', h('ul', { class: 'changes' }, ...offMap.map((c) => changeRow(app, c)))) : null,
    h('p', null, link('Cały PR', () => app.turnCtl.showWhole(), 'Wszystkie zmiany PR naraz')),
    h('ol', { class: 'step-list' }, ...t.steps.map((s, k) => h('li', { class: k === i ? 'on' : k < i ? 'done' : '' },
      link(s.title, () => app.turnCtl.setStep(k), s.title)))));
}

function eventRow(app: App, e: TurnEvent): HTMLElement {
  const t = app.turnCtl.turn!, d = t.decisions[e.id];
  return h('li', { class: `ev-row sev-${e.severity}${d ? ' decided' : ''}${e.verdict === 'refuted' ? ' refuted' : ''}` },
    h('button', { class: 'ev-btn', type: 'button', onclick: () => app.select({ t: 'ev', id: e.id }) },
      h('span', { class: 'ev-ico', html: icon(e.kind) }),
      h('span', { class: 'ev-title' }, e.title),
      h('span', { class: 'ev-state' }, d ? DEC[d] : e.verdict === 'refuted' ? 'obalone' : 'bez decyzji')));
}

export function overviewCard(app: App): void {
  const t = app.turnCtl.turn!;
  // observations of the agent's work have their own block and no decisions
  const findings = splitEvents(t.events).findings;
  const onMap = findings.filter((e) => e.buildingId && app.idx!.building(e.buildingId));
  const noBuilding = findings.filter((e) => !e.buildingId || !app.idx!.building(e.buildingId));
  // data-only files: no building, but a bubble over the wall of their city
  const dataOnly = noBuilding.filter((e) => e.cityId && app.idx!.cities.has(e.cityId));
  const offMap = noBuilding.filter((e) => !dataOnly.includes(e));
  const visible = (e: TurnEvent) => !(t.phase !== 'inspect' && t.decisions[e.id] === 'fix');
  const s = t.summary;
  const head = t.phase === 'inspect'
    ? h('p', null, `Na budowie ${findings.length} ${plural(findings.length, 'zgłoszenie', 'zgłoszenia', 'zgłoszeń')}. Zdecyduj o każdym, które nie zostało obalone. `,
      h('span', { class: 'muted' }, 'Kliknij dymek na mapie albo pozycję z listy.'))
    : t.phase === 'result'
      ? h('p', null, `Ekipy poprawiły ${s.fixed} ${plural(s.fixed, 'zgłoszenie', 'zgłoszenia', 'zgłoszeń')}: ich dymki zniknęły. Odłożone (${s.deferred}) i przyjęte (${s.accepted}) zostają.`)
      : h('p', null, `Budowa odebrana: kolory zmian zdjęte. Na budynkach zostały znaczniki: ${s.deferred} ${plural(s.deferred, 'remont', 'remonty', 'remontów')} i ${s.accepted} ${plural(s.accepted, 'przyjęte ryzyko', 'przyjęte ryzyka', 'przyjętych ryzyk')}.`);
  const content: (Node | null)[] = [agentBlock(app, t), head];
  if (t.phase !== 'inspect') {
    const group = (a: string, label: string) => {
      const list = t.events.filter((e) => t.decisions[e.id] === a);
      return list.length ? section(`${label} (${list.length})`, h('ul', { class: 'ev-list' }, ...list.map((e) => eventRow(app, e)))) : null;
    };
    content.push(group('fix', 'Naprawione'), group('defer', 'Odłożone jako remont'), group('accept', 'Przyjęte'));
    const refuted = findings.filter((e) => !t.decisions[e.id]);
    if (refuted.length) content.push(section(`Bez decyzji (obalone) (${refuted.length})`, h('ul', { class: 'ev-list' }, ...refuted.map((e) => eventRow(app, e)))));
  } else {
    content.push(section(`Na mapie (${onMap.length})`, h('ul', { class: 'ev-list' }, ...onMap.filter(visible).map((e) => eventRow(app, e)))));
    if (dataOnly.length) content.push(section(`Pliki z danymi (${dataOnly.length})`, h('p', { class: 'muted small' }, 'Zgłoszenia o plikach z samymi kształtami danych: bez budynku, dymek stoi nad murem miasta, a ładunek jest podświetlony na mapie.'),
      h('ul', { class: 'ev-list' }, ...dataOnly.filter(visible).map((e) => eventRow(app, e)))));
  }
  if (offMap.length) content.push(section(`Poza mapą (${offMap.length})`, h('p', { class: 'muted small' }, 'Zgłoszenia bez budynku (np. dokumentacja, pliki spoza miast).'),
    h('ul', { class: 'ev-list' }, ...offMap.map((e) => eventRow(app, e)))));
  if (!findings.length) content.push(h('p', { class: 'muted' }, 'Ten pull request nie ma zgłoszeń. Możesz od razu zakończyć turę.'));
  const title = t.phase === 'inspect' ? 'Inspekcja budowy' : t.phase === 'result' ? 'Po rundzie poprawek' : 'Budowa odebrana';
  app.panel.show('Tura', title, ...content);
}

export function groupCard(app: App, refs: string[]): boolean {
  const t = app.turnCtl.turn;
  const items = refs.map((r) => {
    const [kind, id] = [r.slice(0, r.indexOf(':')), r.slice(r.indexOf(':') + 1)];
    if (kind === 'event') { const e = t?.events.find((x) => x.id === id); return e ? eventRow(app, e) : null; }
    const s = app.world!.smells.find((x) => x.id === id);
    return s ? h('li', { class: 'ev-row sev-' + s.severity }, h('button', { class: 'ev-btn', type: 'button', onclick: () => app.select({ t: 'sm', id: s.id }) },
      h('span', { class: 'ev-ico', html: icon(s.kind) }), h('span', { class: 'ev-title' }, s.title),
      h('span', { class: 'ev-state' }, app.idx!.building(s.buildingIds[0])?.name ?? ''))) : null;
  }).filter((x): x is HTMLLIElement => !!x);
  if (!items.length) return false;
  app.panel.show('Dymki w okolicy', `${items.length} ${plural(items.length, 'zgłoszenie', 'zgłoszenia', 'zgłoszeń')}`,
    h('p', { class: 'muted small' }, 'Przybliż kamerę, żeby dymki rozdzieliły się na budynki.'),
    h('ul', { class: 'ev-list' }, ...items));
  return true;
}
