// Change card: what the change of one file in the open PR does, to judge whether it is justified. The verdict, the
// three worst reasons (each a link to what it points at), the file's role in the PR from the code map, and the actions:
// "Pokaż zmiany" (the diff, hunk by hunk), "Budynek" and the walk through the turn's changes. Functions, imports,
// endpoints, shapes, tests and the line counts wait in "Więcej".
import type { App } from '../../app/app';
import type { ChangeDetail, ChangeReason, ChangeRef } from '../../types';
import { h, plural } from '../dom';
import { facts, link } from '../panel';
import { bLink, methodChip } from './common';
import { actions, button, group, more, reasons, verdict } from './brief';
import { highlight, langOf } from '../../logic/highlight';
import { DIFF_CLASS, DIFF_SIGN, diffRows, statusWord, topReasons, walkAt } from '../../logic/changes';
import { ANNEX_INFO } from '../../logic/homestead';

const NATURE: Record<ChangeDetail['nature'], string> = {
  new: 'nowy plik', deleted: 'usunięty plik', moved: 'przeniesiony bez zmian treści', cosmetic: 'komentarze i formatowanie', code: 'zmiana kodu', unknown: 'nie wiadomo',
};
const BASIS: Record<ChangeDetail['basis'], string> = {
  diff: 'diff z klonu repozytorium', scenario: 'scenariusz (hipotetyczny PR)', refactor: 'propozycja przebudowy', unavailable: 'commitów nie ma w klonie',
};
const FN_STATUS = { added: 'nowa', removed: 'usunięta', changed: 'zmieniona' } as const;
const EP_STATUS = { added: 'nowa', removed: 'usunięta', modified: 'zmieniona' } as const;
const SH_STATUS = { added: 'nowy', removed: 'usunięty', modified: 'zmieniony' } as const;

const baseName = (p: string) => p.slice(p.lastIndexOf('/') + 1) || p;

/** Where a reason's `ref` leads (null when the town drawn now does not know it: the reason stays plain text). */
function refAction(app: App, ref: ChangeRef | null): { go: () => void; title: string } | null {
  if (!ref) return null;
  const idx = app.idx!, t = app.turnCtl.turn;
  switch (ref.t) {
    case 'ev': return t?.events.some((e) => e.id === ref.id) ? { go: () => app.select({ t: 'ev', id: ref.id }), title: 'Karta zgłoszenia' } : null;
    case 'b': return idx.building(ref.id) ? { go: () => app.select({ t: 'b', id: ref.id }), title: 'Karta budynku' } : null;
    case 'a': return idx.area(ref.id) ? { go: () => app.select({ t: 'a', id: ref.id }), title: 'Karta osiedla' } : null;
    case 'ep': return idx.endpoints.has(ref.id) ? { go: () => app.select({ t: 'ep', id: ref.id }), title: 'Karta furtki' } : null;
    case 'sh': return idx.shapes.has(ref.id) ? { go: () => app.select({ t: 'sh', id: ref.id }), title: 'Karta ładunku' } : null;
    // a plan dependency opens as from the PR card: its card with the decision, the line bright on the map
    case 'dep': return t?.plan?.dependencies[Number(ref.id)] ? { go: () => app.turnCtl.openDependency(Number(ref.id)), title: 'Karta zależności: decyzja i miejsce na mapie' } : null;
  }
}

function reasonNode(app: App, r: ChangeReason): HTMLElement {
  const a = refAction(app, r.ref);
  return h('span', { class: 'ch-reason t-' + r.tone }, a ? link(r.text, a.go, a.title) : r.text);
}

/** The unified diff of the file: hunk headers, added lines green, removed red, monospace, scrolling sideways. */
export function diffView(d: ChangeDetail): HTMLElement {
  if (!d.diff) return h('p', { class: 'muted small' }, d.note ?? 'Diff tej zmiany nie jest dostępny.');
  const rows = diffRows(d.diff);
  if (!rows.length) return h('p', { class: 'muted small diff-empty' }, d.nature === 'moved' ? 'Treść bez zmian: plik tylko się przeniósł.' : 'Diff jest pusty.');
  // each side is coloured as code of its own, so an open quote of a removed line does not run on into the added ones
  const lang = langOf(d.path), html = rows.map(() => '');
  for (let i = 0; i < rows.length;) {
    if (rows[i].kind === 'hunk') { i++; continue; }
    let end = i;
    while (end < rows.length && rows[end].kind !== 'hunk') end++;
    for (const side of ['del', 'add']) {
      const at = Array.from({ length: end - i }, (_, k) => i + k).filter((k) => rows[k].kind === side || rows[k].kind === 'ctx');
      highlight(at.map((k) => rows[k].text), lang).forEach((x, k) => { html[at[k]] = x; });
    }
    i = end;
  }
  return h('div', { class: 'diff-wrap' },
    h('div', { class: 'diff', role: 'region', 'aria-label': 'Zmiany w pliku', tabindex: 0 },
      h('div', { class: 'diff-in' }, ...rows.map((r, i) => r.kind === 'hunk'
        ? h('div', { class: DIFF_CLASS.hunk }, r.text)
        : h('div', { class: DIFF_CLASS[r.kind] }, h('span', { class: 'dn', 'aria-hidden': 'true' }, r.no ?? ''), h('span', { class: 'ds' }, DIFF_SIGN[r.kind]), h('span', { class: 'dt', html: html[i] || (r.kind === 'meta' ? '\\ brak znaku nowej linii na końcu' : ' ') }))))),
    d.diff.truncated ? h('p', { class: 'muted small' }, 'Diff ucięty po 600 liniach: resztę zobaczysz w repozytorium.') : null);
}

/** "Więcej": every list behind the verdict. */
function moreOf(app: App, d: ChangeDetail, rest: ChangeReason[]): HTMLElement | null {
  const cc = (a: number | null, b: number | null) => (a === null && b === null ? null : a === null ? `CC ${b}` : b === null ? `CC ${a}` : `CC ${a} → ${b}`);
  const fnRow = (f: ChangeDetail['functions'][number]) => h('li', { class: 'ch-fn st-' + f.status },
    h('span', { class: 'chip' }, FN_STATUS[f.status]), ' ', h('span', { class: 'mono' }, f.name),
    cc(f.ccBefore, f.ccAfter) ? h('span', { class: 'muted small' }, ' · ' + cc(f.ccBefore, f.ccAfter)) : null,
    f.nlocAfter !== null || f.nlocBefore !== null ? h('span', { class: 'muted small' }, ` · ${f.nlocBefore ?? 0} → ${f.nlocAfter ?? 0} linii`) : null);
  const impRow = (i: ChangeDetail['imports'][number]) => h('li', null, h('span', { class: i.status === 'added' ? 'add' : 'del' }, i.status === 'added' ? '+ ' : '− '),
    i.buildingId && app.idx!.building(i.buildingId) ? bLink(app, i.buildingId, i.path) : h('span', { class: 'mono' }, i.path));
  const epRow = (e: ChangeDetail['endpoints'][number]) => h('li', null, methodChip(e.method), ' ',
    e.endpointId && app.idx!.endpoints.has(e.endpointId) ? link(e.path, () => app.select({ t: 'ep', id: e.endpointId! }), 'Karta furtki', 'path') : h('span', { class: 'mono' }, e.path),
    h('span', { class: 'muted small' }, ` · ${EP_STATUS[e.status]} · ${e.callers ? `wołają ${e.callers} ${plural(e.callers, 'trasa', 'trasy', 'tras')}` : 'nikt nie woła'}`));
  const shRow = (s: ChangeDetail['shapes'][number]) => h('li', null,
    s.shapeId && app.idx!.shapes.has(s.shapeId) ? link(s.name, () => app.select({ t: 'sh', id: s.shapeId! }), 'Karta ładunku') : h('span', { class: 'mono' }, s.name),
    h('span', { class: 'muted small' }, ' · ' + SH_STATUS[s.status]),
    s.fields.added.length ? h('div', { class: 'small' }, h('span', { class: 'add' }, '+ '), s.fields.added.join(', ')) : null,
    s.fields.removed.length ? h('div', { class: 'small' }, h('span', { class: 'del' }, '− '), s.fields.removed.join(', ')) : null);
  const added = d.imports.filter((i) => i.status === 'added'), removed = d.imports.filter((i) => i.status === 'removed');
  return more(
    h('p', { class: 'mono path-line' }, d.path),
    d.from ? h('p', { class: 'mono small muted' }, 'było: ' + d.from) : null,
    facts([
      ['Linie', d.additions === null && d.deletions === null ? null : h('span', null, h('span', { class: 'add' }, '+' + (d.additions ?? 0)), ' ', h('span', { class: 'del' }, '−' + (d.deletions ?? 0)))],
      ['Rodzaj', NATURE[d.nature]],
      ['Na podstawie', BASIS[d.basis]],
    ]),
    d.note ? h('p', { class: 'muted small' }, d.note) : null,
    rest.length ? group(`Pozostałe powody (${rest.length})`, h('ul', { class: 'reasons' }, ...rest.map((r) => h('li', null, reasonNode(app, r))))) : null,
    d.functions.length ? group(`Funkcje (${d.functions.length})`, h('ul', { class: 'links ch-fns' }, ...d.functions.map(fnRow))) : null,
    d.imports.length ? group(`Importy: ${added.length} ${plural(added.length, 'nowy', 'nowe', 'nowych')}, ${removed.length} ${plural(removed.length, 'usunięty', 'usunięte', 'usuniętych')}`,
      h('ul', { class: 'links' }, ...[...added, ...removed].map(impRow))) : null,
    d.usedBy.length ? group(`Używają go (${d.usedBy.length})`, h('ul', { class: 'links' }, ...d.usedBy.map((u) => h('li', null,
      u.buildingId && app.idx!.building(u.buildingId) ? bLink(app, u.buildingId, u.path) : h('span', { class: 'mono' }, u.path))))) : null,
    d.endpoints.length ? group(`Furtki (${d.endpoints.length})`, h('ul', { class: 'links' }, ...d.endpoints.map(epRow))) : null,
    d.shapes.length ? group(`Ładunki (${d.shapes.length})`, h('ul', { class: 'links' }, ...d.shapes.map(shRow))) : null,
    group('Testy',
      d.tests.changed.length ? h('ul', { class: 'links' }, ...d.tests.changed.map((p) => h('li', { class: 'mono small' }, p)))
        : h('p', { class: 'muted small' }, 'W tym PR nie zmieniono testów tego pliku.'),
      d.tests.hasTests !== null ? h('p', { class: 'muted small' }, d.tests.hasTests ? 'Plik ma testy.' : 'Plik nie ma testów.') : null));
}

export function changeCard(app: App, path: string): boolean {
  const ctl = app.changeCtl, c = ctl.change(path);
  if (!app.turnCtl.turn || !c) return false;
  const load = ctl.load(path);
  const d = load.state === 'ok' ? load.detail : null;
  const where = ctl.where(path);
  const at = walkAt(ctl.walk, path);
  const annex = c.annex ? ANNEX_INFO[c.annex]?.name : null;
  const open = !!d?.diff && ctl.diffOpen(path);
  // a reason that only repeats the verdict ("Tylko komentarze i formatowanie") is not shown twice
  const { top, rest } = topReasons((d?.reasons ?? []).filter((r) => r.text !== d?.verdict.text));
  const head: (Node | null)[] = load.state === 'loading'
    ? [verdict('Sprawdzam, co robi ta zmiana…', 'info')]
    : load.state === 'error'
      ? [verdict('Nie wiadomo, co robi ta zmiana', 'info'), h('p', { class: 'muted small' }, load.message),
        actions(button('Spróbuj ponownie', () => ctl.retry(path)))]
      : [verdict(d!.verdict.text, d!.verdict.tone),
        reasons(top.map((r) => reasonNode(app, r))),
        rest.length ? h('p', { class: 'muted small' }, `i ${rest.length} ${plural(rest.length, 'powód', 'powody', 'powodów')} więcej w „Więcej”`) : null,
        d!.role ? h('p', { class: 'small ch-role' }, h('b', null, 'Rola w PR: '), d!.role) : null];
  const diffTitle = !d ? 'Najpierw wczytuję zmianę' : d.diff ? (open ? 'Zwiń diff' : 'Diff pliku, fragment po fragmencie') : (d.note ?? 'Diff tej zmiany nie jest dostępny');
  const content: (Node | null)[] = [
    ...head,
    actions(
      button(open ? 'Ukryj zmiany' : 'Pokaż zmiany', () => ctl.toggleDiff(path), { primary: true, disabled: !d?.diff, title: diffTitle }),
      where?.building ? button('Budynek', () => app.select({ t: 'b', id: where.building!.id }), { title: 'Karta budynku: ' + where.building.path }) : null),
    at.n > 1 ? h('div', { class: 'ch-walk', role: 'group', 'aria-label': 'Zmiany tego PR po kolei' },
      button('‹ Poprzednia', () => ctl.step(-1), { disabled: !at.prev, title: at.prev ? `Poprzednia zmiana: ${at.prev.path} ([)` : 'To pierwsza zmiana' }),
      h('span', { class: 'ch-pos' }, `${at.i + 1} z ${at.n}`),
      button('Następna ›', () => ctl.step(1), { disabled: !at.next, title: at.next ? `Następna zmiana: ${at.next.path} (])` : 'To ostatnia zmiana' })) : null,
    !where && load.state !== 'loading' ? h('p', { class: 'muted small' }, 'Ten plik nie ma miejsca na mapie (dane, dokumentacja albo test bez budynku).') : null,
    open && d ? diffView(d) : null,
    d ? moreOf(app, d, rest) : more(h('p', { class: 'mono path-line' }, path)),
  ];
  app.panel.show(`Zmiana w PR · ${statusWord(d?.status ?? c.status)}${annex ? ' · ' + annex : ''}`, baseName(path), ...content);
  return true;
}
