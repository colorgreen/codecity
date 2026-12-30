// "Oceń refaktor" of a file or a data shape: Friday's answer (verdict, a row per responsibility with the actions that
// follow from it, cleanups). There are no actions before the assessment. An option is decided on its own (ui/decisions.ts),
// the ticked cleanups go as one order. The window only shows: the model is called by Friday.
import type { App } from '../app/app';
import { h, usd } from './dom';
import { icon } from './icons';
import { escStack } from '../logic/escape';
import {
  answered, EFFORT_PL, elementKey, elementName, KIND_PL, OPTION_PL,
  optionsOf, RISK_PL, waiting, type AssessElement, type Assessment, type AssessList, type AssessOption, type AssessRow,
} from '../logic/assess';
import { cleanupOrder, cleanupRow, optionRow, type FileFindings, type FindingAction, type FindingRow } from '../logic/findings';
import { responsibilityTable } from './assessTable';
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

function optionItem(app: App, o: AssessOption, row: FindingRow, act: (x: FindingAction) => void): HTMLElement {
  return h('li', { class: 'as-opt s-' + row.state },
    h('div', { class: 'as-opt-top' },
      h('div', { class: 'as-opt-h' }, h('b', null, o.title), h('span', { class: 'as-tag' }, row.what),
        o.recommended ? h('span', { class: 'as-tag ok' }, 'rekomendacja') : null, o.migration ? h('span', { class: 'as-tag warn' }, 'migracja danych') : null),
      h('div', { class: 'as-opt-act' }, ...decisionButtons(app, row, act))),
    h('p', null, o.why),
    o.move ? h('p', { class: 'small muted' }, 'do ', h('span', { class: 'mono' }, o.move.dir), ` · powiązane pliki poza domeną: ${o.move.before} → ${o.move.after}`,
      o.move.mutual ? h('b', null, ' · oba katalogi zaczną zależeć od siebie nawzajem') : null) : null,
    h('p', { class: 'small muted' }, [EFFORT_PL[o.effort], RISK_PL[o.risk], o.lines.length ? `widać w liniach ${o.lines.join(', ')}` : ''].filter(Boolean).join(' · ')),
    o.steps.length ? h('details', null, h('summary', { class: 'small' }, `Kroki (${o.steps.length})`), h('ol', { class: 'small' }, ...o.steps.map((s) => h('li', null, s)))) : null);
}

/** "Porządki": small fixes ticked together and sent as one order (one PR); each can be ignored on its own. */
function cleanupSection(app: App, path: string, a: Assessment, ignored: ReadonlySet<string>, act: (row: FindingRow, x: FindingAction) => void): HTMLElement | null {
  const rows = (a.data!.cleanups ?? []).map((c) => ({ c, row: cleanupRow(path, a, c, ignored) }));
  if (!rows.length) return null;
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
    return h('li', { class: 'as-clean s-' + row.state }, h('label', null, box, h('span', null, h('b', null, c.title), ' ', h('span', { class: 'as-tag' }, row.what),
      h('span', { class: 'small as-clean-fix' }, c.fix, c.lines.length ? h('span', { class: 'muted' }, ` · ${c.lines.length > 1 ? 'linie' : 'linia'} ${c.lines.join(', ')}`) : null))),
    app.source.ignoreFinding || row.state === 'ordered' ? h('span', { class: 'as-opt-act' }, ...own) : null);
  };
  return h('section', { class: 'as-cleanups' }, h('div', { class: 'as-clean-h' }, h('h3', null, `Porządki (${rows.length})`), app.source.orderFinding && rows.some((x) => x.row.state === 'open') ? h('span', { class: 'as-opt-act' }, fix, issue) : null),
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
  const closeBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Zamknij', title: 'Zamknij (Esc)', html: icon('close'), onclick: () => close() });
  const modal = h('div', { class: 'modal rf', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'as-title' },
    h('div', { class: 'm-head' }, h('h2', { id: 'as-title' }, 'Ocena refaktoru', h('span', { class: 'muted rf-where' }, ' · ' + (only ? only.symbol : path.split('/').pop()))), closeBtn),
    h('p', { class: 'mono small muted as-path' }, path + (pr ? ` · kod z PR #${pr.number}` : '')), body, status, foot);
  const back = h('div', { class: 'modal-back as-modal', onclick: (e: Event) => { if (e.target === back) close(); } }, modal);
  const unEsc = escStack.push('assess', () => { if (!back.isConnected) return false; close(); });
  function close() { clearTimeout(timer); back.remove(); unEsc(); }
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

  const backBtn = () => h('button', { class: 'btn', type: 'button', onclick: () => { clearTimeout(timer); say(''); void menu(); } }, '‹ Wszystkie oceny');

  function result(a: Assessment): void {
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
    const items = (list: AssessOption[]) => h('ul', { class: 'as-opts' }, ...list.map((o) => { const row = optionRow(path, a, o, ignored); return optionItem(app, o, row, (x) => void act(row, x)); }));
    // what the assessment advises stands open; the other ways are one click away
    const actions = (id: string | null) => {
      const all = optionsOf(d, id), main = all.filter((o) => o.recommended), rest = all.filter((o) => !o.recommended);
      return all.length ? h('div', { class: 'as-acts' }, main.length ? items(main) : null,
        rest.length ? h('details', null, h('summary', { class: 'small' }, `${main.length ? 'Inne możliwości' : 'Możliwości, których AI nie zaleca'} (${rest.length})`), items(rest)) : null) : null;
    };
    const whole = actions(null);
    body.replaceChildren(head,
      a.atHead === false ? h('p', { class: 'as-stale' }, 'Ten plik zmienił się po ocenie: propozycje mogą być nieaktualne.') : '',
      d.cleanups === null ? h('p', { class: 'as-stale' }, 'Starsza ocena: nie mówi, które odpowiedzialności zostawić, i nie ma porządków. „Oceń od nowa” je doda.') : '',
      h('p', null, h('b', null, a.summary)),
      h('ul', { class: 'as-reasons' }, ...d.reasons.map((r) => h('li', null, r.text, r.line !== null ? h('span', { class: 'muted small' }, ` · linia ${r.line}`) : null))),
      d.responsibilities.length ? responsibilityTable(d, a.kind, (r) => actions(r.id)) : '',
      whole ? h('section', null, h('h3', null, a.symbol ? 'Cały element' : 'Cały plik'), whole) : '',
      cleanupSection(app, path, a, ignored, (row, x) => void act(row, x)) ?? '',
      known && !known.canOrder && (d.options.length || d.cleanups?.length) ? h('p', { class: 'small muted' }, known.reason) : '');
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
