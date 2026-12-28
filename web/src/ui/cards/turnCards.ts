// Cards of the turn: the current build step and the whole PR (both with "Zmiany planu"), the findings (the worst
// three to decide on; every list, with "Poza mapą", in "Więcej") and bubble groups.
import type { App } from '../../app/app';
import type { Change, TurnEvent } from '../../types';
import { h, plural } from '../dom';
import { link } from '../panel';
import { icon } from '../icons';
import { changeDot, changeRow, shapeBlock, shapeChip } from './common';
import { allList, group, more, topList } from './brief';
import { changeSize, sevScore } from '../../logic/brief';
import { agentBlock } from './agent';
import { planBlock } from './planBlock';
import { boundsBlock } from './bounds';
import { splitEvents } from '../../logic/turnRules';

const LAYER: Record<string, string> = { data: 'dane', logic: 'logika', api: 'API', ui: 'interfejs', tests: 'testy', other: 'inne' };
const DEC: Record<string, string> = { fix: 'ekipa', defer: 'remont', accept: 'przyjęte' };

/** A change as one short line: colour badge, file name (full path on hover) and the size. */
function changeLine(app: App, c: Change): HTMLElement {
  const b = buildingOf(app, c);
  const name = c.path.slice(c.path.lastIndexOf('/') + 1);
  return h('span', null, changeDot(c.status), ' ', b ? link(name, () => app.select({ t: 'b', id: b.id }), c.path, 'path') : h('span', { class: 'mono', title: c.path }, name),
    h('span', { class: 'muted small' }, ` +${c.additions ?? 0} −${c.deletions ?? 0}`));
}

/** The building of a change; in "Po" of a refactor proposal the after-world's building with its path. */
function buildingOf(app: App, c: Change) {
  if (app.turnCtl.view === 'po') return app.world!.buildings.find((b) => b.path === c.path || b.annexes.some((a) => a.path === c.path));
  return c.buildingId ? app.idx!.building(c.buildingId) : undefined;
}

const placedIn = (app: App) => (c: Change) => !!buildingOf(app, c) || (app.turnCtl.view !== 'po' && !!c.site);

/** The plan block of a turn card: not in "Po" (the map draws the after-world's own dependencies), nor an empty one of a proposal. */
function planOf(app: App, t: Parameters<typeof planBlock>[1]) {
  const p = t.plan;
  if (app.turnCtl.view === 'po' || (t.after && p && !p.dependencies.length && !p.endpoints.length && !p.resources.length)) return { head: null, more: null };
  return planBlock(app, t);
}

/** The whole PR at once: how the agent worked, the plan warnings, the three biggest changes and the steps; every
 *  change per step in "Więcej". The change colours are in the turn bar. */
function wholeCard(app: App): void {
  const t = app.turnCtl.turn!;
  const placed = placedIn(app);
  const all = t.steps.flatMap((s) => s.changes);
  const off = all.filter((c) => !placed(c));
  const plan = planOf(app, t);
  const bounds = boundsBlock(app, t);
  const po = app.turnCtl.view === 'po';
  app.panel.show(po ? 'Propozycja · po zmianie' : `${t.after ? 'Propozycja' : 'Budowa'} · cały PR · ${t.steps.length} ${plural(t.steps.length, 'krok', 'kroki', 'kroków')}`, t.pr.title,
    bounds.head,
    t.review ? h('p', { class: 'muted small clamp3', title: 'Kliknij, aby rozwinąć', onclick: (e: Event) => (e.currentTarget as HTMLElement).classList.toggle('open') }, 'Review: ' + t.review.summary) : null,
    agentBlock(app, t),
    plan.head,
    topList('Zmiany', all, (c) => changeLine(app, c), { score: changeSize, which: 'największe' }),
    po ? null : h('ol', { class: 'step-list' }, ...t.steps.map((s, k) => h('li', null, link(s.title, () => app.turnCtl.setStep(k), 'Pokaż ten krok')))),
    more(
      bounds.more,
      plan.more,
      ...t.steps.map((s, k) => {
        const onMap = s.changes.filter(placed);
        return group(`${k + 1}. ${s.title} (${onMap.length})`, onMap.length ? h('ul', { class: 'changes' }, ...onMap.map((c) => changeRow(app, c)))
          : h('p', { class: 'muted small' }, s.changes.length ? 'tylko ładunki albo pliki bez miejsca na mapie' : 'brak zmian'));
      }),
      off.length ? group(`Zmiany bez miejsca na mapie (${off.length})`, h('ul', { class: 'changes' }, ...off.map((c) => changeRow(app, c)))) : null,
      h('p', { class: 'muted small' }, po ? 'Przeniesione budynki stoją na nowych miejscach (żółte), puste działki po nich mają żółty obrys.'
        : 'Pliki bez budynku stoją jako półprzezroczyste duchy; reszta miasta jest przygaszona.')));
}

export function stepCard(app: App): void {
  if (app.turnCtl.whole) { wholeCard(app); return; }
  const t = app.turnCtl.turn!, i = app.turnCtl.step, st = t.steps[i];
  if (!st) { app.panel.show('Budowa', 'Brak kroków budowy', h('p', { class: 'muted' }, 'Ten pull request nie ma zmian do pokazania.')); return; }
  const placed = placedIn(app);
  const onMap = st.changes.filter(placed);
  const cargo = st.changes.filter((c) => !placed(c) && c.shapeIds?.length);
  const offMap = st.changes.filter((c) => !placed(c) && !c.shapeIds?.length);
  const shapes = [...new Set(st.changes.flatMap((c) => c.shapeIds ?? []))];
  const plan = planOf(app, t);
  const shapeName = (sid: string) => { const s = app.idx!.shapes.get(sid); return h('span', null, s ? shapeChip(s.kind) : null, ' ', link(s?.name ?? sid, () => app.select({ t: 'sh', id: sid }), 'Karta ładunku')); };
  app.panel.show(`Budowa · krok ${i + 1} z ${t.steps.length} · warstwa: ${LAYER[st.layer] ?? st.layer}`, st.title,
    i === 0 && t.review ? h('p', { class: 'muted small clamp3', title: 'Kliknij, aby rozwinąć', onclick: (e: Event) => (e.currentTarget as HTMLElement).classList.toggle('open') }, 'Review: ' + t.review.summary) : null,
    i === 0 ? agentBlock(app, t) : null,
    shapes.length ? h('p', { class: 'small', title: 'Drogi i ulice, które je wiozą, są podświetlone na mapie.' }, `Zmienione ładunki (${shapes.length}): `,
      ...shapes.slice(0, 3).flatMap((sid, k) => [k ? ', ' : '', shapeName(sid)]), shapes.length > 3 ? ` i ${shapes.length - 3} więcej` : '') : null,
    onMap.length ? topList('Zmiany na mapie', onMap, (c) => changeLine(app, c), { score: changeSize, which: 'największe' })
      : h('p', { class: 'muted small' }, shapes.length ? 'Ten krok zmienia tylko ładunki.' : 'Brak zmian na mapie.'),
    plan.head,
    more(
      allList('Zmiany na mapie', onMap, (c) => changeRow(app, c), 3, 200, 'changes'),
      offMap.length ? group(`Zmiany bez budynku (${offMap.length})`, h('ul', { class: 'changes' }, ...offMap.map((c) => changeRow(app, c)))) : null,
      cargo.length ? group(`Pliki z ładunkami (${cargo.length})`, h('ul', { class: 'changes' }, ...cargo.map((c) => changeRow(app, c)))) : null,
      ...shapes.map((sid) => shapeBlock(app, sid)),
      plan.more,
      group('Kroki', h('ol', { class: 'step-list' }, ...t.steps.map((s, k) => h('li', { class: k === i ? 'on' : k < i ? 'done' : '' },
        link(s.title, () => app.turnCtl.setStep(k), s.title)))))));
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
    ? h('p', null, `Na budowie ${findings.length} ${plural(findings.length, 'zgłoszenie', 'zgłoszenia', 'zgłoszeń')}, do decyzji ${s.open}. `,
      h('span', { class: 'muted' }, 'Kliknij dymek na mapie albo pozycję z listy.'))
    : t.phase === 'result'
      ? h('p', null, `Ekipy poprawiły ${s.fixed} ${plural(s.fixed, 'zgłoszenie', 'zgłoszenia', 'zgłoszeń')}: ich dymki zniknęły. Odłożone (${s.deferred}) i przyjęte (${s.accepted}) zostają.`)
      : h('p', null, `Budowa odebrana: kolory zmian zdjęte. Na budynkach zostały znaczniki: ${s.deferred} ${plural(s.deferred, 'remont', 'remonty', 'remontów')} i ${s.accepted} ${plural(s.accepted, 'przyjęte ryzyko', 'przyjęte ryzyka', 'przyjętych ryzyk')}.`);
  const bounds = boundsBlock(app, t);
  const content: (Node | null)[] = [bounds.head, head];
  const rows = (list: TurnEvent[]) => h('ul', { class: 'ev-list' }, ...list.map((e) => eventRow(app, e)));
  const rest: (Node | null)[] = [];
  if (t.phase !== 'inspect') {
    const decided = (a: string, label: string) => {
      const list = t.events.filter((e) => t.decisions[e.id] === a);
      return list.length ? group(`${label} (${list.length})`, rows(list)) : null;
    };
    // what stays on the buildings after the round: remonts first, they are the work left
    const left = findings.filter((e) => t.decisions[e.id] === 'defer' || t.decisions[e.id] === 'accept');
    content.push(topList('Zostaje na budynkach', left, (e) => eventRow(app, e), { score: sevScore, which: 'najpoważniejsze', cls: 'ev-list' }));
    rest.push(decided('fix', 'Naprawione'), decided('defer', 'Odłożone jako remont'), decided('accept', 'Przyjęte'));
    const refuted = findings.filter((e) => !t.decisions[e.id]);
    if (refuted.length) rest.push(group(`Bez decyzji (obalone) (${refuted.length})`, rows(refuted)));
  } else {
    const open = findings.filter((e) => e.verdict !== 'refuted' && !t.decisions[e.id] && visible(e));
    content.push(open.length ? topList('Do decyzji', open, (e) => eventRow(app, e), { score: sevScore, which: 'najpoważniejsze', cls: 'ev-list' })
      : findings.length ? h('p', { class: 'muted small' }, 'Wszystkie zgłoszenia mają decyzję. Możesz zakończyć turę.') : null);
    rest.push(group(`Na mapie (${onMap.length})`, rows(onMap.filter(visible))));
    if (dataOnly.length) rest.push(group(`Pliki z danymi (${dataOnly.length})`, h('p', { class: 'muted small' }, 'Bez budynku: dymek stoi nad murem miasta, ładunek jest podświetlony na mapie.'),
      rows(dataOnly.filter(visible))));
  }
  if (offMap.length) rest.push(group(`Poza mapą (${offMap.length})`, h('p', { class: 'muted small' }, 'Zgłoszenia bez budynku (np. dokumentacja, pliki spoza miast).'), rows(offMap)));
  content.push(agentBlock(app, t), more(bounds.more, ...rest));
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
