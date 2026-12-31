// "Oceń refaktor" of a file or a data shape: Friday's answer: the verdict, then two tabs, the responsibilities with the
// actions that follow from them and the cleanups. Nothing unfolds inside: steps and alternatives explain themselves in a
// tooltip, a line number opens the code beside. There are no actions before the assessment. An option is decided on its own (ui/decisions.ts),
// the ticked cleanups go as one order. The window only shows: the model is called by Friday.
import type { App } from '../app/app';
import { h, plural, usd } from './dom';
import { icon } from './icons';
import { escStack } from '../logic/escape';
import {
  answered, EFFORT_PL, elementKey, elementName, KIND_PL, OPTION_PL,
  optionsOf, RISK_PL, waiting, type AssessElement, type Assessment, type AssessList, type AssessOption, type AssessRow,
} from '../logic/assess';
import { cleanupOrder, cleanupRow, optionRow, type FileFindings, type FindingAction, type FindingRow } from '../logic/findings';
import { lineLink, lineLinks, responsibilityMatrix } from './assessTable';
import { CodePane } from './codePane';
import { hideTip, withTip } from './tooltip';
import { decisionButtons } from './decisions';

const POLL_MS = 2500;

/** The open turn's PR when it changes this file: then its code is assessed instead of the map's commit. */
export function prOf(app: App, path: string): { id: string; number: number } | null {
  const t = app.turnCtl.turn;
  if (!t || t.pr.source !== 'friday' || t.pr.number === null || !/^open$/i.test(t.pr.state)) return null;
  return t.steps.some((s) => s.changes.some((c) => c.path === path)) ? { id: t.pr.id, number: t.pr.number } : null;
}

const mark = (a: AssessRow) => waiting(a) ? h('span', { class: 'as-tag' }, 'w toku…') : a.state === 'failed' ? h('span', { class: 'as-tag bad' }, 'nie udała się')
  : a.verdict === 'keep' ? h('span', { class: 'as-tag ok' }, 'zostaw') : h('span', { class: 'as-tag warn' }, 'warto zmienić');

type Open = (line: number) => void;
type Act = (row: FindingRow, x: FindingAction) => void;

/** What stands behind a proposal, in its tooltip: why (when the row does not say it), cost, risk, steps. */
const optionTip = (o: AssessOption, why: boolean) => () => [h('b', null, o.title), why && o.why ? h('p', null, o.why) : null,
  h('p', { class: 'muted' }, [EFFORT_PL[o.effort], RISK_PL[o.risk]].filter(Boolean).join(' · ')),
  o.steps.length ? h('ol', null, ...o.steps.map((s) => h('li', null, s))) : null];

/** One proposal. The recommended one says why; another way to do it is one line, the rest in its tooltip. */
function optionItem(app: App, o: AssessOption, row: FindingRow, open: Open, act: Act): HTMLElement {
  const tags = [h('span', { class: 'as-tag' }, row.what), o.migration ? h('span', { class: 'as-tag warn' }, 'migracja danych') : null];
  const steps = o.steps.length ? withTip(h('button', { class: 'as-steps', type: 'button' }, `${o.steps.length} ${plural(o.steps.length, 'krok', 'kroki', 'kroków')}`), optionTip(o, false)) : null;
  return h('li', { class: `as-opt s-${row.state}${o.recommended ? ' rec' : ''}` },
    h('div', { class: 'as-opt-top' },
      h('div', { class: 'as-opt-h' }, o.recommended ? h('b', null, o.title) : withTip(h('span', { class: 'as-alt', tabindex: '0' }, o.title), optionTip(o, true)), ...tags, o.recommended ? steps : null),
      h('div', { class: 'as-opt-act' }, ...decisionButtons(app, row, (x) => act(row, x)))),
    o.recommended ? h('p', null, o.why, ...(o.lines.length ? [' · ', ...lineLinks(o.lines, open)] : [])) : null,
    o.move ? h('p', { class: 'small muted' }, 'do ', h('span', { class: 'mono' }, o.move.dir), ` · powiązane pliki poza domeną: ${o.move.before} → ${o.move.after}`,
      o.move.mutual ? h('b', null, ' · oba katalogi zaczną zależeć od siebie nawzajem') : null) : null);
}

/** "Porządki": small fixes ticked together and sent as one order (one PR); each can be ignored on its own. */
function cleanupSection(app: App, path: string, a: Assessment, ignored: ReadonlySet<string>, open: Open, act: Act): HTMLElement | null {
  const rows = (a.data!.cleanups ?? []).map((c) => ({ c, row: cleanupRow(path, a, c, ignored) }));
  if (!rows.length) return h('p', { class: 'muted' }, 'Nic do posprzątania.');
  const picked = new Set(rows.filter((x) => x.row.state === 'open').map((x) => x.c.id));
  const btn = (label: string, x: FindingAction, cls: string) => h('button', { class: 'fx-b ' + cls, type: 'button', onclick: () => act(cleanupOrder(a, [...picked]), x) }, label);
  const fix = btn('', 'fix', 'go'), issue = btn('Issue', 'issue', '');
  const draw = () => { fix.textContent = `Popraw zaznaczone (${picked.size})`; fix.disabled = issue.disabled = !picked.size || app.findings.busy !== null; };
  draw();
  const item = ({ c, row }: (typeof rows)[number]) => {
    const box = row.state === 'open' && app.source.orderFinding ? h('input', { type: 'checkbox', checked: true, onchange: (e: Event) => {
      if ((e.target as HTMLInputElement).checked) picked.add(c.id); else picked.delete(c.id);
      draw();
    } }) : null;
    // "Popraw" and "Issue" are the section's: here only the state, "Ignoruj" and "Przywróć"
    const own = row.state === 'ordered' ? decisionButtons(app, row, (x) => act(row, x)) : decisionButtons(app, row, (x) => act(row, x)).slice(-1);
    return h('li', { class: 'as-clean s-' + row.state }, h('label', null, box, h('span', null, h('b', null, c.title), ' ', h('span', { class: 'as-tag' }, row.what), h('span', { class: 'small as-clean-fix' }, c.fix))),
    h('span', { class: 'as-clean-l small' }, ...lineLinks(c.lines, open)),
    app.source.ignoreFinding || row.state === 'ordered' ? h('span', { class: 'as-opt-act' }, ...own) : null);
  };
  return h('section', { class: 'as-cleanups' }, h('div', { class: 'as-clean-h' }, h('p', { class: 'small muted' }, 'Zaznaczone idą razem: jedno issue, jeden PR.'), app.source.orderFinding && rows.some((x) => x.row.state === 'open') ? h('span', { class: 'as-opt-act' }, fix, issue) : null),
    h('ul', { class: 'as-list' }, ...rows.map(item)));
}

/** The whole file, one data shape in it (its card), or the answer of an assessment made already (`id`). */
export async function openAssessDialog(app: App, path: string, what?: AssessElement | { id: number }): Promise<void> {
  document.querySelector('.modal-back.as-modal')?.remove();
  const at = what && 'id' in what ? what.id : null, only = what && 'kind' in what ? what : undefined;
  const key = app.key, pr = prOf(app, path), src = app.source;
  let list: AssessList | null = null, known: FileFindings | null = null, busy = false, timer = 0;
  const chosen: AssessElement = only ?? { kind: 'module', path, symbol: '', line: null };
  const status = h('p', { class: 'rf-status', role: 'status', 'aria-live': 'polite' });
  const say = (t: string, cls = '') => { status.textContent = t; status.className = 'rf-status ' + cls; };
  const body = h('div', { class: 'rf-body as-body' }, h('p', { class: 'muted' }, 'Wczytuję…'));
  const foot = h('div', { class: 'rf-foot' });
  /** the tab in front stays there when the answer is drawn again (after an order, while it is polled) */
  let tab: 'resp' | 'clean' = 'resp', shown: Assessment | null = null;
  const building = app.world?.buildings.find((b) => b.path === path);
  const pane = new CodePane({ path, read: (line, context) => src.source(key, path, line, context, shown?.id),
    enter: building ? (line) => { close(); void app.prefab.openAt(building.id, line); } : null, onClose: () => modal.classList.remove('with-code') });
  const openLine: Open = (line) => { hideTip(); modal.classList.add('with-code'); void pane.show(line); };
  const closeBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Zamknij', title: 'Zamknij (Esc)', html: icon('close'), onclick: () => close() });
  const modal = h('div', { class: 'modal rf as-win', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'as-title' },
    h('div', { class: 'm-head' }, h('h2', { id: 'as-title' }, 'Ocena refaktoru', h('span', { class: 'muted rf-where' }, ' · ' + (only ? only.symbol : path.split('/').pop()))), closeBtn),
    h('p', { class: 'mono small muted as-path' }, path + (pr ? ` · kod z PR #${pr.number}` : '')), h('div', { class: 'as-main' }, body, pane.el), status, foot);
  const back = h('div', { class: 'modal-back as-modal', onclick: (e: Event) => { if (e.target === back) close(); } }, modal);
  const unEsc = escStack.push('assess', () => { if (!back.isConnected) return false; close(); });
  function close() { hideTip(); if (pane.open) pane.close(); clearTimeout(timer); back.remove(); unEsc(); }
  document.body.append(back);
  closeBtn.focus();
  const alive = () => back.isConnected && app.key === key;

  async function start(e: AssessElement, focus: string, refresh = false): Promise<void> {
    if (busy) return;
    const old = refresh || !list ? null : answered(list.items, e, focus, pr?.number ?? null);
    if (old) return show(old.id);
    busy = true;
    say('Zlecam ocenę…');
    try {
      const id = await src.assessOrder!(key, { ...e, focus, refresh, ...(pr ? { prId: pr.id } : {}) });
      if (alive()) { say(''); await show(id); }
    } catch (err) {
      if (alive()) say((err as Error).message, 'err');
    } finally {
      busy = false;
    }
  }

  async function show(id: number): Promise<void> {
    clearTimeout(timer);
    let a: Assessment;
    try { [a, known] = await Promise.all([src.assessment!(key, id), src.findings?.(key, path).catch(() => null) ?? null]); } catch (e) { if (alive()) say((e as Error).message, 'err'); return; }
    if (!alive()) return;
    result(a);
    if (waiting(a)) timer = window.setTimeout(() => void show(id), POLL_MS);
  }

  const backBtn = () => h('button', { class: 'btn', type: 'button', onclick: () => { clearTimeout(timer); say(''); if (pane.open) pane.close(); void menu(); } }, '‹ Wszystkie oceny');

  function result(a: Assessment): void {
    // the lines are those of the version this assessment read
    if (shown?.id !== a.id) { shown = a; pane.reset(a.atHead === false ? 'wersja pliku z chwili oceny' : ''); }
    const head = h('p', { class: 'as-head' }, h('b', { class: a.symbol ? 'mono' : null }, elementName(a)), h('span', { class: 'muted' }, ` · ${KIND_PL[a.kind]}${a.focus ? ' · ' + (OPTION_PL[a.focus] ?? a.focus) : ''} `), mark(a));
    const again = list?.enabled && !waiting(a) ? h('button', { class: 'btn', type: 'button', title: 'Nowe wywołanie AI dla tego samego elementu',
      onclick: () => void start(a, a.focus, true) }, a.state === 'failed' ? 'Spróbuj ponownie' : 'Oceń od nowa') : null;
    if (waiting(a) || !a.data) {
      body.replaceChildren(head, h('p', { class: waiting(a) ? 'muted' : 'err' }, waiting(a)
        ? (a.state === 'queued' ? 'Ocena zaraz ruszy.' : 'Friday czyta kod i ocenia.') + ' Możesz zamknąć okno: wynik zostanie przy tym pliku.'
        : `Ocena się nie udała: ${a.error ?? 'brak danych'}`));
      foot.replaceChildren(backBtn(), h('span', { class: 'spacer' }), again ?? '');
      return;
    }
    const d = a.data, ignored = new Set(known?.ignored ?? []);
    const act = async (row: FindingRow, x: FindingAction) => {
      if (await app.findings.act(path, row, x, known) && alive()) await show(a.id);
    };
    // the advised ones first, the other ways as single quiet lines under them
    const actions = (id: string | null) => {
      const all = optionsOf(d, id), split = all.findIndex((o) => !o.recommended);
      return all.length ? h('ul', { class: 'as-opts' }, ...all.flatMap((o, i) => [
        i === split ? h('li', { class: 'small muted' }, split ? 'Inaczej:' : 'Możliwe, ale AI nie zaleca:') : null,
        optionItem(app, o, optionRow(path, a, o, ignored), openLine, (row, x) => void act(row, x))]).filter((x): x is HTMLLIElement => !!x)) : null;
    };
    const whole = actions(null);
    const open = (list: FindingRow[]) => list.filter((r) => r.state === 'open').length;
    const nResp = open(d.options.filter((o) => o.recommended).map((o) => optionRow(path, a, o, ignored))), nClean = open((d.cleanups ?? []).map((c) => cleanupRow(path, a, c, ignored)));
    const panel = h('div', { class: 'as-panel', role: 'tabpanel' });
    const tabBtn = (id: typeof tab, label: string, n: number) => h('button', { class: 'as-tab', type: 'button', role: 'tab', 'data-tab': id, onclick: () => { tab = id; draw(); } }, label, n ? h('span', { class: 'as-n', title: 'Tyle czeka na Twoją decyzję' }, n) : null);
    const tabs = h('div', { class: 'as-tabs', role: 'tablist' }, tabBtn('resp', 'Odpowiedzialności', nResp), tabBtn('clean', 'Porządki', nClean));
    const draw = () => {
      hideTip();
      for (const b of tabs.children) b.setAttribute('aria-selected', String((b as HTMLElement).dataset.tab === tab));
      panel.replaceChildren(...(tab === 'resp' ? [
        d.responsibilities.length ? responsibilityMatrix(d, a.kind, openLine, (r) => actions(r.id)) : null,
        whole ? h('section', { class: 'as-row' }, h('div', { class: 'as-row-l' }, h('h3', null, a.symbol ? 'Cały element' : 'Cały plik')), h('div', { class: 'as-row-r' }, whole)) : null,
        !d.responsibilities.length && !whole ? h('p', { class: 'muted' }, 'Ta ocena nie ma odpowiedzialności ani propozycji.') : null,
      ] : [cleanupSection(app, path, a, ignored, openLine, (row, x) => void act(row, x))]).filter((x): x is HTMLElement => !!x));
    };
    draw();
    const top = body.scrollTop;
    body.replaceChildren(head,
      a.atHead === false ? h('p', { class: 'as-stale' }, 'Ten plik zmienił się po ocenie: propozycje mogą być nieaktualne.') : '',
      d.cleanups === null ? h('p', { class: 'as-stale' }, 'Starsza ocena: nie mówi, które odpowiedzialności zostawić, i nie ma porządków. „Oceń od nowa” je doda.') : '',
      h('p', null, h('b', null, a.summary)),
      h('ul', { class: 'as-reasons' }, ...d.reasons.map((r) => h('li', null, r.text, ...(r.line !== null ? [' · ', lineLink(r.line, openLine)] : [])))),
      tabs, panel,
      known && !known.canOrder && (d.options.length || d.cleanups?.length) ? h('p', { class: 'small muted' }, known.reason) : '');
    body.scrollTop = top;
    foot.replaceChildren(backBtn(), again ?? '', h('span', { class: 'spacer' }), h('button', { class: 'btn rf-close', type: 'button', onclick: () => close() }, 'Zamknij'));
  }

  async function menu(): Promise<void> {
    try { list = await src.assessments!(key, path); } catch (e) { if (alive()) body.replaceChildren(h('p', { class: 'err' }, (e as Error).message)); return; }
    if (!alive()) return;
    const ask = h('button', { class: 'btn primary', type: 'button', onclick: () => void start(chosen, '') }, 'Oceń refaktor');
    const mine = only ? list.items.filter((a) => elementKey(a) === elementKey(only)) : list.items;
    body.replaceChildren(
      list.enabled ? h('p', null, 'AI we Friday oceni każdą odpowiedzialność: co zostaje, co wydzielić, co przenieść i co posprzątać. Nic nie zmienia w kodzie: potem wybierasz, co wykonać.') : h('p', { class: 'err' }, list.reason ?? 'Oceny są wyłączone.'),
      list.enabled ? h('div', { class: 'as-new' }, ask) : '',
      list.enabled && list.avgUsd !== null ? h('p', { class: 'small muted' }, `Koszt modelu: średnio ${usd(list.avgUsd)} za ocenę.`) : '',
      mine.length ? h('div', null, h('h3', null, 'Oceny tego ' + (only ? 'elementu' : 'pliku')), h('ul', { class: 'as-list' }, ...mine.map((a) => h('li', null,
        h('button', { class: 'as-item', type: 'button', onclick: () => void show(a.id) }, h('span', null, elementName(a), h('span', { class: 'muted' },
          `${a.focus ? ' · ' + (OPTION_PL[a.focus] ?? a.focus) : ''}${a.number !== null ? ` · PR #${a.number}` : ''}${a.atHead === false ? ' · plik się zmienił' : ''}`)), mark(a)))))) : '');
    foot.replaceChildren(h('span', { class: 'spacer' }), h('button', { class: 'btn rf-close', type: 'button', onclick: () => close() }, 'Zamknij'));
  }

  if (at) {
    try { list = await src.assessments!(key, path); } catch { /* the answer shows without "Oceń od nowa" */ }
    if (alive()) await show(at);
    return;
  }
  await menu();
}
