// Building card, one screen without "Więcej": four coloured gauges, refactor tiles (Friday assesses at once, like the
// upgrades of a building in a game), the table "Do poprawy" with a decision per row (fix, issue, ignore), the issues
// that name the file, and its connections as bars per estate. In a turn the PR's change and findings come first.
import type { App } from '../../app/app';
import { h, usd } from '../dom';
import { link, section } from '../panel';
import { icon } from '../icons';
import { toCss } from '../../logic/lens';
import { KIND_INFO } from '../../logic/kinds';
import { aLink, methodChip } from './common';
import { actions, askButton, button, topList } from './brief';
import { gauges, sevScore, type Gauge } from '../../logic/brief';
import { ANNEX_INFO, annexOfChange, annexWords } from '../../logic/homestead';
import { previewSection } from './preview';
import { statusWord } from '../../logic/changes';
import { abstractionSection } from './abstraction';
import { byEstate, findingRows, ISSUE_STATE, type FindingRow } from '../../logic/findings';
import { fullOf, waiting } from '../../logic/assess';
import { openAssessDialog } from '../assessDialog';
import { responsibilityTable } from '../assessTable';
import { ASSESSING } from '../../app/findings';
import { decisionButtons } from '../decisions';
import type { FileState } from '../../app/findings';
import { WORK_STYLE, workLine } from '../../logic/work';
import { reviewEvents } from '../../logic/mapLayers';

/** Rows with their reason open, and whether the ignored ones show (kept while the card is drawn again). */
const opened = new Set<string>();
/** Rows of the table in view; the rest unfolds (the issues and connections stay near). */
const SHOWN_ROWS = 8;

function gauge(g: Gauge): HTMLElement {
  return h('li', { class: 'kpi t-' + g.tone, title: g.title }, h('span', { class: 'kpi-l' }, g.label), h('b', { class: 'kpi-v' }, g.value),
    h('span', { class: 'kpi-bar' + (g.limit ? ' lim' : '') }, h('i', { style: `width:${Math.round(g.fill * 100)}%` })), h('span', { class: 'kpi-s' }, g.sub));
}

/** "Przebudowa": first the assessment of the whole file, the actions only come from its answer (in its window). */
function rebuild(app: App, path: string, st: FileState): HTMLElement | null {
  if (!app.source.assessOrder || !app.source.assessments) return null;
  const off = st.loading ? 'Wczytuję…' : st.list?.enabled ? null : st.list?.reason ?? 'Oceny są niedostępne.';
  const a = fullOf(st.list?.items ?? []), run = app.findings.busy === ASSESSING || (!!a && waiting(a));
  const cost = st.list?.avgUsd != null ? ` Koszt modelu: średnio ${usd(st.list.avgUsd)}.` : '';
  const ask = (label: string, again: boolean) => button(label, () => void app.findings.assess(path, again), { disabled: !!off, title: off ?? `AI ocenia każdą odpowiedzialność pliku. Niczego nie zmienia w kodzie.${cost}` });
  const title = 'Przebudowa', why = off && !st.loading ? h('p', { class: 'small muted' }, off) : null;
  if (run) return section(title, h('p', { class: 'rb-run', role: 'status' }, h('span', { class: 'ico-wrap', html: icon('eye') }), 'AI ocenia… wynik pojawi się tutaj.'));
  if (!a || a.state !== 'done') return section(title, a ? h('p', { class: 'err' }, `Ocena się nie udała: ${a.error ?? 'brak powodu'}`) : null,
    actions(ask(a ? 'Spróbuj ponownie' : 'Oceń refaktor', false)), why ?? (a ? null : h('p', { class: 'small muted' }, 'Najpierw ocena AI, potem akcje, które z niej wynikają.')));
  const d = st.done.find((x) => x.id === a.id)?.data ?? null, clean = d?.cleanups?.length ?? 0, stale = a.atHead === false;
  return section(title,
    h('p', { class: 'rb-sum' }, h('span', { class: 'as-tag ' + (a.verdict === 'keep' ? 'ok' : 'warn') }, a.verdict === 'keep' ? 'zostaw' : 'warto zmienić'), ' ', a.summary),
    stale ? h('p', { class: 'small muted' }, 'Plik zmienił się po tej ocenie.') : null,
    d?.responsibilities.length ? responsibilityTable(d, a.kind) : null,
    actions(button(clean ? `Szczegóły i akcje · porządki: ${clean}` : 'Szczegóły i akcje', () => void openAssessDialog(app, path, { id: a.id }), { primary: !stale }),
      stale || !d?.cleanups ? ask('Oceń od nowa', !stale) : null), why);
}

function findingRow(app: App, id: string, path: string, r: FindingRow): HTMLElement[] {
  const open = opened.has(r.key);
  const row = h('tr', { class: `fx t-${r.tone} s-${r.state}` },
    h('td', { class: 'fx-what' },
      r.line !== null ? link(r.name, () => void app.prefab.openAt(id, r.line!), `Pokaż kod: linia ${r.line}`, 'fx-n mono') : h('span', { class: 'fx-n' }, r.name),
      h('button', { class: 'fx-badge', type: 'button', 'aria-expanded': String(open), title: open ? 'Zwiń' : 'Dlaczego i co zrobić', onclick: () => { if (!opened.delete(r.key)) opened.add(r.key); app.sync(); } },
        h('span', { class: 'ico-wrap', html: icon(r.icon) }), r.what, r.value !== null ? h('b', null, ` ${r.value}${r.limit !== null ? '/' + r.limit : ''}`) : null)),
    h('td', { class: 'fx-act' }, ...decisionButtons(app, r, (a) => void app.findings.act(path, r, a))));
  if (!open) return [row];
  return [row, h('tr', { class: 'fx-more' }, h('td', { colspan: 2 }, r.why ? h('p', null, r.why) : null, r.steps.length ? h('ol', null, ...r.steps.map((s) => h('li', null, s))) : null))];
}

/** "Zleciłeś: #980 – Friday poprawia": the work ordered here on this building, one line with its link. */
function workRow(app: App, id: string): HTMLElement | null {
  const w = app.work.byBuilding.get(id);
  if (!w) return null;
  const l = workLine(w), st = WORK_STYLE[w.phase];
  return h('p', { class: `work-line ph-${w.phase}`, style: `--ph:${toCss(st.color)}`, title: l.title },
    h('span', { class: 'work-dot', 'aria-hidden': 'true' }),
    l.href ? h('a', { href: l.href, target: '_blank', rel: 'noopener' }, l.text) : h('span', null, l.text));
}

function findings(app: App, id: string, path: string, st: FileState): HTMLElement {
  const smells = app.world!.smells.filter((s) => s.file === path || s.buildingIds.includes(id));
  const rows = findingRows(path, smells, st.done, st.findings);
  const live = rows.filter((r) => r.state !== 'ignored'), quiet = rows.filter((r) => r.state === 'ignored');
  const table = (list: FindingRow[]) => h('table', { class: 'fx-table' }, h('tbody', null, ...list.flatMap((r) => findingRow(app, id, path, r))));
  const n = live.filter((r) => r.state === 'open').length;
  return section(n ? `Do poprawy (${n})` : 'Do poprawy', workRow(app, id), live.length ? table(live.slice(0, SHOWN_ROWS)) : h('p', { class: 'fx-ok' }, h('span', { class: 'ico-wrap', html: icon('accept') }), 'Nic do poprawy.'),
    live.length > SHOWN_ROWS ? h('details', { class: 'all-list', 'data-k': 'fx-rest' }, h('summary', null, `Pozostałe (${live.length - SHOWN_ROWS})`), table(live.slice(SHOWN_ROWS))) : null,
    quiet.length ? h('details', { class: 'all-list', 'data-k': 'fx-quiet' }, h('summary', null, `Ignorowane (${quiet.length})`), table(quiet)) : null);
}

function issues(st: FileState): HTMLElement | null {
  const list = st.findings?.issues ?? [];
  if (!list.length) return null;
  const open = list.filter((i) => i.state !== 'closed'), closed = list.filter((i) => i.state === 'closed');
  const ul = (l: typeof list) => h('ul', { class: 'iss' }, ...l.map((i) => h('li', { class: 'is-' + i.state },
    h('span', { class: 'iss-dot', title: ISSUE_STATE[i.state] }), i.number !== null ? h('b', null, `#${i.number}`) : h('b', null, 'w kolejce'),
    i.url ? h('a', { href: i.url, target: '_blank', rel: 'noopener', title: i.title }, i.title) : h('span', { title: i.title }, i.title))));
  return section(open.length ? `Issues (${open.length})` : 'Issues', open.length ? ul(open) : null,
    closed.length ? h('details', { class: 'all-list', 'data-k': 'iss-closed' }, h('summary', null, `Zamknięte (${closed.length})`), ul(closed)) : null);
}

const SHOWN_ESTATES = 5;
/** Files on the other end of the imports, per estate as a bar; an estate unfolds to its files. */
function links(app: App, dir: 'out' | 'in', files: string[]): HTMLElement | null {
  const idx = app.idx!, groups = byEstate(files, idx.areaOf);
  const max = groups[0]?.files.length ?? 1, title = dir === 'out' ? 'Zależy od' : 'Używają go';
  const row = (g: (typeof groups)[number]) => h('details', { class: 'cn', 'data-k': `cn-${dir}:${g.areaId}` },
    h('summary', null, h('span', { class: 'cn-n' }, idx.area(g.areaId)?.name ?? 'poza osiedlami'), h('span', { class: 'cn-bar' }, h('i', { style: `width:${Math.round((g.files.length / max) * 100)}%` })), h('b', null, String(g.files.length))),
    h('div', { class: 'cn-files' }, ...g.files.map((f) => { const b = idx.building(f); return link(b?.name ?? f, () => app.select({ t: 'b', id: f }), b?.path ?? f, 'chip'); })));
  return h('div', { class: 'cn-col', style: `--t:${toCss(app.theme.street[dir === 'out' ? 0 : 1])}` }, h('h4', null, (dir === 'out' ? '→ ' : '← ') + title, h('b', null, ` ${files.length}`)),
    files.length ? null : h('p', { class: 'muted small' }, dir === 'out' ? 'niczego nie importuje' : 'nikt go nie importuje'),
    ...groups.slice(0, SHOWN_ESTATES).map(row),
    groups.length > SHOWN_ESTATES ? h('details', { class: 'all-list', 'data-k': 'cn-all-' + dir }, h('summary', null, `Pozostałe osiedla (${groups.length - SHOWN_ESTATES})`), ...groups.slice(SHOWN_ESTATES).map(row)) : null);
}

export function buildingCard(app: App, id: string): boolean {
  const idx = app.idx!, b = idx.building(id);
  if (!b) return false;
  const det = app.details.get(id);
  const turn = app.turnCtl.turn;
  const events = reviewEvents(turn?.events.filter((e) => e.buildingId === id) ?? [], app.layers);
  // in "Po" of a refactor proposal the buildings are the after-world's: a change finds its building by path
  const po = app.turnCtl.view === 'po';
  const changes = turn?.steps.flatMap((s) => s.changes).filter((c) => (po ? c.path === b.path || b.annexes.some((a) => a.path === c.path) : c.buildingId === id)) ?? [];
  const last = changes[changes.length - 1];
  const annexChange = last ? annexOfChange(last, b) : null;
  const info = KIND_INFO[b.kind] ?? KIND_INFO.other;
  // an anchor, not a button: the line wraps as text on a narrow card (a button would wrap as one box)
  const change = last ? h('a', { class: 'ch-line bc-change', href: '#', role: 'button', title: 'Karta zmiany: co robi ta zmiana, diff i powody',
    onclick: (e: Event) => { e.preventDefault(); e.stopPropagation(); app.changeCtl.select(last.path, false); } },
    `W tym PR: ${statusWord(last.status)}${annexChange ? ' (' + ANNEX_INFO[annexChange.kind].name + ')' : ''} · `,
    h('span', { class: 'add' }, '+' + changes.reduce((n, c) => n + (c.additions ?? 0), 0)), ' ',
    h('span', { class: 'del' }, '−' + changes.reduce((n, c) => n + (c.deletions ?? 0), 0)), ' · ',
    h('span', { class: 'ch-go' }, 'Co się zmienia ›')) : null;
  // a class or function picked in the search: its code is one click away
  const at = app.codeAt?.buildingId === id ? app.codeAt : null;
  const st = po ? null : app.findings.of(b.path);
  const gates = idx.gateByBuilding.get(id) ?? [];
  const content: (Node | null)[] = [
    h('p', { class: 'bc-path' }, aLink(app, b.areaId), h('span', { class: 'mono small muted', title: b.path }, h('bdi', null, b.path))),
    change,
    events.length ? topList('Zgłoszenia', events, (e) => link(e.title, () => app.select({ t: 'ev', id: e.id }), e.title, 'sev-' + e.severity), { score: sevScore, which: 'najpoważniejsze' }) : null,
    h('ul', { class: 'kpis' }, ...gauges(b, app.world!.buildings).map(gauge)),
    po ? h('p', { class: 'small muted' }, 'Miasto po zmianie (propozycja): szczegóły pliku są w widoku „Przed”.')
      : actions(at ? button(`Kod: ${at.name} :${at.line}`, () => void app.prefab.openAt(id, at.line), { primary: true, title: `Wejdź do środka i pokaż kod w linii ${at.line}` }) : null,
        button('Wejdź do środka', () => void app.prefab.enter(id), { primary: !at, title: 'Cały kod pliku, jego funkcje i metryki' }), askButton(app)),
    st ? rebuild(app, b.path, st) : null,
    st ? findings(app, id, b.path, st) : null,
    st ? issues(st) : null,
    abstractionSection(app, b.id),
    previewSection(app, b),
    po ? null : det ? section('Połączenia', links(app, 'out', det.importsOut), links(app, 'in', det.importsIn)) : h('p', { class: 'muted' }, 'Wczytuję połączenia…'),
    det?.endpoints.length || gates.length ? section(`API (${det?.endpoints.length ?? 0})`, h('ul', { class: 'bc-api' }, ...(det?.endpoints ?? []).map((eid) => {
      const e = idx.endpoints.get(eid);
      return h('li', null, e ? methodChip(e.ep.method) : null, link(e ? e.ep.path : eid, () => app.select({ t: 'ep', id: eid }), undefined, 'mono'));
    })), gates.length ? h('div', { class: 'chips' }, ...gates.map((g) => link('Brama ' + g.name, () => app.select({ t: 'g', id: g.id }), g.name, 'chip'))) : null) : null,
    det?.shapes.length ? section(`Dane (${det.shapes.length})`, h('div', { class: 'chips' }, ...det.shapes.map((sid) => {
      const s = idx.shapes.get(sid);
      return link(s?.name ?? sid, () => app.select({ t: 'sh', id: sid }), s ? `${s.name}: ${s.fields.length} pól` : sid, 'chip' + (s ? ' shape-' + s.kind : ''));
    }))) : null,
    b.annexes.length ? section('Obok pliku', h('div', { class: 'chips' }, ...b.annexes.map((a) => h('span', { class: 'chip', title: a.path }, ANNEX_INFO[a.kind].name, a.count !== null ? ' · ' + annexWords(a).replace(/^[^:]*: /, '') : '')))) : null,
  ];
  app.panel.show(info.name + (b.shared ? ' · współdzielony' : ''), b.name, ...content);
  return true;
}
