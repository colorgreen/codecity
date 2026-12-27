// Event card (a finding of the turn, with the three decisions) and smell card (outside a turn).
import type { App } from '../../app/app';
import type { Action, Smell, SourceExcerpt, TurnEvent } from '../../types';
import { h, plural, usd } from '../dom';
import { chip, facts, link, section } from '../panel';
import { icon } from '../icons';
import { aLink, bLink, shapeBlock } from './common';
import { flowsBetween } from '../../logic/flows';
import { flowTitle } from './flow';
import { crewsLeft, isObservation } from '../../logic/turnRules';
import { AGENT_KIND } from './agent';

const KIND: Record<string, string> = { bug: 'błąd', smell: 'zapach kodu', architecture: 'architektura', tests: 'testy', security: 'bezpieczeństwo',
  docs: 'dokumentacja', other: 'inne', complexity: 'złożoność', size: 'rozmiar', cycle: 'cykl', layer: 'warstwy', coupling: 'sprzężenie', tangle: 'splot osiedli' };
const SEV: Record<string, string> = { bad: 'poważne', warn: 'ostrzeżenie', info: 'informacja' };
const VERDICT: Record<string, string> = { confirmed: 'potwierdzone', refuted: 'obalone', unclear: 'niejasne' };
const SOURCE: Record<string, string> = { review: 'review', codemap: 'mapa kodu', smell: 'zapach kodu', scenario: 'scenariusz' };
const DECISION: Record<Action, string> = { fix: 'wysłana ekipa', defer: 'odłożone jako remont', accept: 'przyjęte' };

const excerpts = new Map<string, SourceExcerpt | 'error' | 'loading'>();

/** Source lines around a line (fetched once per file and line, then cached). */
export function excerpt(app: App, file: string, line: number | null, context = 6): HTMLElement | null {
  if (!file || line === null) return null;
  const key = `${app.key}|${file}|${line}|${context}`;
  const got = excerpts.get(key);
  if (!got) {
    excerpts.set(key, 'loading');
    app.source.source(app.key, file, line, context)
      .then((x) => excerpts.set(key, x)).catch(() => excerpts.set(key, 'error')).finally(() => app.sync());
  }
  if (!got || got === 'loading') return h('p', { class: 'muted' }, 'Wczytuję fragment kodu…');
  if (got === 'error') return h('p', { class: 'muted' }, 'Fragment kodu niedostępny.');
  return h('pre', { class: 'code' }, ...got.lines.map((l, i) => h('span', { class: 'cl' + (got.start + i === line ? ' hit' : '') },
    h('span', { class: 'ln' }, String(got.start + i)), l || ' ')));
}

function decisionBlock(app: App, e: TurnEvent): HTMLElement {
  const t = app.turnCtl.turn!;
  const cur = t.decisions[e.id];
  const left = crewsLeft(t);
  const editable = t.phase === 'inspect' || t.phase === 'build';
  const cost = t.budget.avgFixupUsd !== null ? ` Średnio ${usd(t.budget.avgFixupUsd)} za rundę poprawek.` : '';
  const opts: { a: Action; label: string; key: string; why: string; disabled: boolean }[] = [
    { a: 'fix', label: 'Wyślij ekipę', key: '1', disabled: cur !== 'fix' && left <= 0,
      why: cur === 'fix' ? 'Ekipa już pracuje nad tym zgłoszeniem.' : left > 0
        ? `Poprawka w tej rundzie. Zużywa 1 ekipę (wolne: ${left} z ${t.budget.crews}).${cost}`
        : `Brak wolnych ekip (${t.budget.crews} w pracy). Cofnij inną decyzję, żeby zwolnić ekipę.` },
    { a: 'defer', label: 'Odłóż jako remont', key: '2', disabled: false,
      why: 'Nie teraz: budowa zostaje odebrana, a na budynku zostaje znacznik remontu do zrobienia później.' },
    { a: 'accept', label: 'Przyjmij', key: '3', disabled: false,
      why: 'Uznajesz, że tak zostaje. Znacznik przyjętego ryzyka zostaje na budynku.' },
  ];
  const buttons = opts.map((o) => h('button', {
    class: `decision d-${o.a}${cur === o.a ? ' on' : ''}`, type: 'button', disabled: !editable || o.disabled || app.turnCtl.busy,
    'aria-pressed': String(cur === o.a), title: `${o.label} (${o.key})`,
    onclick: () => void app.turnCtl.decide(e.id, cur === o.a ? null : o.a),
  }, h('span', { class: 'd-ico', html: icon(o.a) }), h('span', { class: 'd-text' }, h('strong', null, o.label, h('kbd', null, o.key)), h('span', null, o.why))));
  return section('Decyzja', e.verdict === 'refuted' ? h('p', { class: 'muted' }, 'Zgłoszenie obalone: decyzja nie jest wymagana.') : null,
    h('div', { class: 'decisions' }, ...buttons),
    !editable ? h('p', { class: 'muted' }, 'Tura zakończona: decyzji nie można zmienić.') : cur ? h('p', { class: 'muted small' }, 'Kliknij wybraną decyzję ponownie (lub 0), żeby ją cofnąć.') : null);
}

export function eventCard(app: App, id: string): boolean {
  const t = app.turnCtl.turn;
  const e = t?.events.find((x) => x.id === id);
  if (!t || !e) return false;
  const order = app.turnCtl.ordered();
  const pos = order.indexOf(id);
  const d = t.decisions[e.id];
  if (isObservation(e)) return observationCard(app, e);
  const nav = h('div', { class: 'row-btns' },
    h('button', { class: 'btn small', type: 'button', title: 'Poprzednie zgłoszenie (P)', onclick: () => app.turnCtl.cycleEvent(-1) }, '‹ Poprzednie'),
    h('span', { class: 'muted' }, `${pos + 1} z ${order.length}`),
    h('button', { class: 'btn small', type: 'button', title: 'Następne zgłoszenie (N)', onclick: () => app.turnCtl.cycleEvent(1) }, 'Następne ›'));
  app.panel.show(`Zgłoszenie · ${KIND[e.kind] ?? e.kind}`, e.title,
    nav,
    h('div', { class: 'chips' }, chip(SEV[e.severity], 'sev-' + e.severity), chip(KIND[e.kind] ?? e.kind),
      e.verdict ? chip(VERDICT[e.verdict], 'v-' + e.verdict) : chip('bez weryfikacji'), chip('źródło: ' + (SOURCE[e.source] ?? e.source)),
      d ? chip(DECISION[d], 'd-' + d) : null),
    e.detail ? h('p', null, e.detail) : null,
    e.fix ? section('Proponowana poprawka', h('p', null, e.fix)) : null,
    decisionBlock(app, e),
    e.evidence ? section('Dowód', h('p', { class: 'evidence' }, e.evidence)) : null,
    e.shapeIds?.length ? section(`Zmiana ładunku (${e.shapeIds.length})`,
      h('p', { class: 'muted small' }, 'Plik definiuje kształty danych; drogi i ulice, które je wiozą, są podświetlone na mapie.'),
      ...e.shapeIds.map((sid) => shapeBlock(app, sid))) : null,
    section('Miejsce', facts([['Plik', h('span', { class: 'mono' }, e.file + (e.line !== null ? ':' + e.line : ''))],
      ['Budynek', e.buildingId ? bLink(app, e.buildingId) : h('span', { class: 'muted' }, e.shapeIds?.length ? 'plik tylko z danymi: ładunek, nie budynek' : 'poza mapą')]]),
    excerpt(app, e.file, e.line)));
  return true;
}

/** An observation of how the agent worked: what the records say, no decision buttons. */
function observationCard(app: App, e: TurnEvent): boolean {
  app.panel.show(`Jak pracował agent · ${AGENT_KIND[e.kind] ?? e.kind}`, e.title,
    h('div', { class: 'chips' }, chip(SEV[e.severity], 'sev-' + e.severity), h('span', { class: 'chip obs-chip' }, 'obserwacja · bez decyzji')),
    e.detail ? h('p', null, e.detail) : null,
    e.evidence ? section('Zapisy', h('p', { class: 'evidence mono' }, e.evidence)) : null,
    e.buildingId || e.file ? section('Miejsce', facts([['Plik', e.file ? h('span', { class: 'mono' }, e.file) : null],
      ['Budynek', e.buildingId && app.idx!.building(e.buildingId) ? bLink(app, e.buildingId) : null]])) : null,
    h('p', { class: 'note' }, h('span', { class: 'ico-wrap', html: icon('eye') }), 'To obserwacja z zapisów frameworku: nie wymaga decyzji i nie blokuje odbioru budowy.'),
    h('div', { class: 'row-btns' }, h('button', { class: 'btn small', type: 'button', onclick: () => { app.sel = null; app.turnCtl.panelDismissed = false; app.sync(); } }, '‹ Wróć do tury')));
  return true;
}

export function smellCard(app: App, id: string): boolean {
  const s = app.world!.smells.find((x) => x.id === id);
  if (!s) return false;
  if (!s.buildingIds.length && s.areaIds.length) return tangleCard(app, s);
  app.panel.show(`Zapach kodu · ${KIND[s.kind] ?? s.kind}`, s.title,
    h('div', { class: 'chips' }, chip(SEV[s.severity], 'sev-' + s.severity), chip(KIND[s.kind] ?? s.kind)),
    h('p', null, s.detail),
    facts([['Plik', h('span', { class: 'mono' }, s.file + (s.line !== null ? ':' + s.line : ''))], ['Funkcja', s.function],
      ['Wartość', s.value !== null ? String(s.value) : null], ['Limit', s.limit !== null ? String(s.limit) : null]]),
    section(`${plural(s.buildingIds.length, 'Budynek', 'Budynki', 'Budynki')}`, h('ul', { class: 'links' }, ...s.buildingIds.map((b) => h('li', null, bLink(app, b))))),
    excerpt(app, s.file, s.line));
  return true;
}

/** A tangle of estates: the estates by name and the flows between them. */
function tangleCard(app: App, s: Smell): boolean {
  const flows = flowsBetween(app.world!.flows, s.areaIds);
  app.panel.show(`Zapach kodu · ${KIND[s.kind] ?? s.kind}`, s.title,
    h('div', { class: 'chips' }, chip(SEV[s.severity], 'sev-' + s.severity), chip(KIND[s.kind] ?? s.kind)),
    h('p', null, s.detail),
    section(`Osiedla (${s.areaIds.length})`, h('ul', { class: 'links' }, ...s.areaIds.map((a) => h('li', null, aLink(app, a))))),
    section(`Przepływy (${flows.length})`, flows.length
      ? h('ul', { class: 'links' }, ...flows.map((f) => h('li', null, link(flowTitle(app, f), () => app.select({ t: 'fl', id: f.id })),
        h('span', { class: 'muted' }, ` · ${f.imports} ${plural(f.imports, 'import', 'importy', 'importów')}${f.calls ? `, ${f.calls} wywołań` : ''}`))))
      : h('p', { class: 'muted' }, 'Brak przepływów między tymi osiedlami w danych mapy.')),
    h('p', { class: 'muted small' }, 'Kliknij przepływ, żeby zobaczyć, które budynki go tworzą.'));
  return true;
}
