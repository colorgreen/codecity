// The plan of an estate split (app/split.ts): the verdict, at most three reasons, ONE table of the proposed estates in
// step order (name and responsibility, size, imports to rewrite, risk, the owner's Zostaw / Zmień / Usuń), what stays
// in the package (folded), the warnings one line each, a note to the whole plan, "Popraw propozycję" and "Zatwierdź
// plan". Older versions are read-only; an estate already ordered shows its issue instead of the decision.
import type { App } from '../../app/app';
import { h, num, plural } from '../dom';
import { toCss } from '../../logic/lens';
import { actions, more, reasons, verdict } from './brief';
import {
  SPLIT_SHOW_FILES, splitAction as actionOf, EXAMPLE_NOTE, MAX_ESTATE_NOTE, MAX_NOTE, MAX_REASONS, RISK_PL, VERDICT_PL, VERDICT_TIP, buttons, emptyDraft, issueText, planRows, sizeShare,
  versionTabs, warningLines, type PlanRow, type Risk, type RowVerdict, type SplitPlan,
} from '../../logic/split';

const RISK_SHAPE: Record<Risk, string> = { low: '●', medium: '▲', high: '◆' };

export function splitCard(app: App): boolean {
  const ctl = app.split, p = ctl.plan;
  const kicker = 'Podział osiedla';
  const title = ctl.path || 'Osiedle';
  if (!p) {
    app.panel.show(kicker, title, ctl.error ? h('p', { class: 'split-error', role: 'alert' }, ctl.error) : h('p', { class: 'muted' }, 'Wczytuję plan…'),
      actions(h('button', { class: 'btn', type: 'button', onclick: () => ctl.close() }, 'Wróć do mapy')));
    return true;
  }
  const head: (Node | null)[] = [versionBar(app, p), p.example ? h('p', { class: 'chips' }, h('span', { class: 'chip split-example' }, EXAMPLE_NOTE)) : null];
  if (p.state === 'queued' || p.state === 'running') {
    app.panel.show(kicker, title, ...head, verdict('AI ocenia…', 'info'),
      h('p', { class: 'muted' }, 'Friday czyta osiedle i proponuje mniejsze. To trwa zwykle kilka minut; plan pokaże się tutaj sam.'));
    return true;
  }
  if (p.state === 'failed' || !p.data) {
    app.panel.show(kicker, title, ...head, verdict('Nie udało się', 'bad'), h('p', { class: 'split-error' }, p.error || 'Friday nie zwrócił planu.'));
    return true;
  }
  const d = p.data;
  const readOnly = p.example || !p.newest;
  const stale = p.atHead === false ? h('p', { class: 'split-warn-line' }, `Katalog zmienił się od oceny (commit ${(p.sha ?? '').slice(0, 7)}): plan może już nie pasować. Zleć nową ocenę.`) : null;
  const err = ctl.error ? h('p', { class: 'split-error', role: 'alert' }, ctl.error) : null;
  if (d.verdict === 'keep' || !d.estates.length) {
    app.panel.show(kicker, title, ...head, verdict('Zostaw jak jest', 'ok'), h('p', { class: 'split-summary' }, d.summary), reasons(d.reasons.slice(0, MAX_REASONS)), stale, err);
    return true;
  }
  const rows = planRows(p);
  // an older version or an example: no decisions to take (what made the next version is shown there)
  const shown = readOnly ? emptyDraft() : ctl.draft;
  const reviseBtn = h('button', { class: 'btn', type: 'button', 'data-k': 'split-revise', onclick: () => void ctl.revise() }, ctl.busy === 'revise' ? 'Wysyłam…' : 'Popraw propozycję');
  const approveBtn = h('button', { class: 'btn primary', type: 'button', 'data-k': 'split-approve', onclick: () => void ctl.approve() }, ctl.busy === 'approve' ? 'Wysyłam…' : 'Zatwierdź plan');
  const why = h('p', { class: 'muted small split-why' });
  const refresh = () => {
    const nb = buttons(p, ctl.draft, ctl.of(p.path).list, !!ctl.busy);
    reviseBtn.disabled = !nb.revise.enabled; reviseBtn.title = nb.revise.reason ?? 'Friday zrobi nową wersję planu według Twoich decyzji i uwag';
    approveBtn.disabled = !nb.approve.enabled; approveBtn.title = nb.approve.reason ?? `Zleć ${nb.options.length} ${plural(nb.options.length, 'krok', 'kroki', 'kroków')} po kolei`;
    why.textContent = nb.approve.enabled ? '' : nb.approve.reason ?? '';
  };
  refresh();
  const table = h('table', { class: 'split-table' + (readOnly ? ' ro' : '') },
    h('thead', null, h('tr', null, h('th', null, 'Osiedle'), h('th', null, 'Wielkość'), h('th', { title: 'Importy do przepisania' }, 'Importy'), h('th', null, 'Ryzyko'),
      h('th', null, readOnly ? 'Decyzja' : 'Twoja decyzja'))),
    h('tbody', null, ...rows.flatMap((r) => estateRow(app, r, rows, shown, readOnly, refresh))));
  const core = d.core.fileCount ? h('details', { class: 'split-core', 'data-k': 'split-core' },
    h('summary', null, `Zostaje w ${p.path.split('/').pop()}: ${d.core.fileCount} ${plural(d.core.fileCount, 'plik', 'pliki', 'plików')}`),
    d.core.reason ? h('p', { class: 'muted small' }, d.core.reason) : null,
    h('ul', { class: 'split-files' }, ...d.core.files.map((f) => h('li', { class: 'mono' }, f.slice(p.path.length + 1) || f)))) : null;
  const warns = warningLines(d);
  const note = readOnly ? null : h('label', { class: 'split-note' }, h('span', null, 'Uwagi do całego planu'),
    noteField('split-note', ctl.draft.note, MAX_NOTE, 'Np. „połącz Obsługę żądań z panelem”, „nie ruszaj importów w testach”', (v) => { ctl.note(null, v); refresh(); }));
  const req = p.revision > 1 && (p.request.note || p.request.estateNotes.length) ? h('details', { class: 'split-req', 'data-k': 'split-req' },
    h('summary', null, `Wersja ${p.revision} powstała z Twoich poleceń`),
    p.request.note ? h('p', null, p.request.note) : null,
    h('ul', null, ...p.request.estateNotes.map((n) => h('li', null, h('b', null, VERDICT_PL[n.verdict]), ' ', n.estate, n.note ? ': ' + n.note : '')))) : null;
  const implement = readOnly ? null : h('label', { class: 'split-impl', title: 'Każdy krok od razu trafi do implementacji: osobny PR z recenzją' },
    h('input', { type: 'checkbox', checked: ctl.implement, onchange: (e: Event) => { ctl.implement = (e.target as HTMLInputElement).checked; } }), ' Od razu implementuj');
  const ordered = Object.keys(p.issues).length;
  app.panel.show(kicker, title, ...head,
    verdict(`Podziel na ${rows.length} ${plural(rows.length, 'osiedle', 'osiedla', 'osiedli')}`, 'warn'),
    h('p', { class: 'split-summary' }, d.summary),
    reasons(d.reasons.slice(0, MAX_REASONS)), stale,
    h('p', { class: 'muted small split-hint', 'aria-live': 'polite' }, app.split.viewLoading ? 'Buduję widok po podziale…'
      : app.split.view === 'po' ? 'Po: nowe osiedla w kolorach wierszy, wewnątrz dzielonego osiedla. Najedź na wiersz albo go dotknij.'
        : 'Przed: pliki w kolorach osiedli, do których trafią. Najedź na wiersz albo go dotknij.'),
    table, core,
    warns.length ? h('ul', { class: 'split-warns' }, ...warns.map((w) => h('li', null, w))) : null,
    req, note, err,
    ordered ? h('p', { class: 'muted small' }, `Zlecone: ${ordered} z ${rows.length}.`) : null,
    actions(readOnly ? null : reviseBtn, implement, readOnly ? null : approveBtn), why,
    more(h('div', { class: 'm-group' }, h('h4', null, 'Dane'), h('p', { class: 'muted small' },
      `${num(d.facts.files)} plików, ${num(d.facts.nloc)} linii${d.facts.module ? ', moduł ' + d.facts.module : ''}${p.sha ? ', commit ' + p.sha.slice(0, 7) : ''}.`))));
  refocus(app);
  return true;
}

function estateRow(app: App, r: PlanRow, rows: readonly PlanRow[], draft: { rows: Record<string, { verdict: RowVerdict; note: string }> }, readOnly: boolean, refresh: () => void): HTMLElement[] {
  const ctl = app.split, e = r.estate, dec = draft.rows[e.id];
  const risk = r.step?.risk ?? 'medium';
  // a mouse lights the row while over it; a finger lights it with a tap (and the next tap puts it out)
  let touch = false;
  const pick = () => { if (touch) ctl.hover(ctl.hovered === e.id ? null : e.id); };
  const cells = h('tr', { 'data-estate': e.id, class: (ctl.hovered === e.id ? 'hot ' : '') + (dec?.verdict === 'drop' ? 'dropped' : ''),
    onpointerdown: (ev: Event) => { touch = (ev as PointerEvent).pointerType !== 'mouse'; },
    onpointerenter: (ev: Event) => { if ((ev as PointerEvent).pointerType === 'mouse') ctl.hover(e.id); },
    onpointerleave: (ev: Event) => { if ((ev as PointerEvent).pointerType === 'mouse') ctl.hover(null); } },
    h('td', { class: 'se-name', 'data-label': 'Osiedle', onclick: pick, title: e.why },
      h('span', { class: 'se-step', style: `background:${toCss(r.color)}` }, String(r.step?.step ?? '·')),
      h('span', { class: 'se-text' }, h('b', null, e.name), h('span', { class: 'se-resp' }, e.responsibility))),
    h('td', { class: 'se-size', 'data-label': 'Wielkość', title: `${num(e.nloc)} linii` },
      h('span', { class: 'se-bar' }, h('span', { style: `width:${Math.round(sizeShare(e, rows) * 100)}%;background:${toCss(r.color)}` })),
      h('span', { class: 'se-files' }, `${e.fileCount} ${plural(e.fileCount, 'plik', 'pliki', 'plików')}`)),
    h('td', { class: 'se-imp', 'data-label': 'Importy', title: 'Importy do przepisania' }, `↻ ${num(e.importsToRewrite)}`),
    h('td', { class: 'se-risk risk-' + risk, 'data-label': 'Ryzyko', title: r.step?.why ?? RISK_PL[risk] }, h('span', { class: 'se-shape', 'aria-hidden': 'true' }, RISK_SHAPE[risk]), ' ', RISK_PL[risk].replace('ryzyko ', '')),
    h('td', { class: 'se-dec', 'data-label': 'Decyzja' }, r.issue ? issueCell(r) : readOnly ? (dec ? h('b', null, VERDICT_PL[dec.verdict]) : h('span', { class: 'muted' }, '–'))
      : h('div', { class: 'seg se-seg', role: 'group', 'aria-label': `Decyzja: ${e.name}` }, ...(['keep', 'change', 'drop'] as const).map((v) =>
        h('button', { class: 'seg-btn small' + (dec?.verdict === v ? ' on v-' + v : ''), type: 'button', 'aria-pressed': String(dec?.verdict === v), title: VERDICT_TIP[v],
          'data-k': `dec-${e.id}-${v}`, onclick: () => { ctl.decide(e.id, v); if (v === 'change') setTimeout(() => app.panel.el.querySelector<HTMLTextAreaElement>(`[data-focus="note-${e.id}"]`)?.focus(), 0); } }, VERDICT_PL[v])))));
  const out = [cells];
  if (!r.issue && dec?.verdict === 'change') {
    out.push(h('tr', { class: 'se-note-row', 'data-estate-note': e.id }, h('td', { colspan: '5' },
      readOnly ? h('p', { class: 'small' }, dec.note || '–')
        : noteField(`note-${e.id}`, dec.note, MAX_ESTATE_NOTE, `Co zmienić w „${e.name}”? Np. „przenieś też clock.py”`, (v) => { ctl.note(e.id, v); refresh(); }))));
  }
  return out;
}

function issueCell(r: PlanRow): HTMLElement {
  const i = r.issue!;
  const label = issueText(i);
  return i.url ? h('a', { class: 'se-issue', href: i.url, target: '_blank', rel: 'noopener', title: i.title || label }, label)
    : h('span', { class: 'se-issue muted', title: i.title || 'Czeka w kolejce Friday na założenie issue' }, label);
}

function noteField(key: string, value: string, max: number, placeholder: string, onInput: (v: string) => void): HTMLTextAreaElement {
  const t = h('textarea', { class: 'split-text', rows: '2', maxlength: String(max), placeholder, 'data-focus': key, oninput: () => onInput(t.value) });
  t.value = value;
  return t;
}

/** The card is drawn again (a decision, a poll): the field being typed in keeps the focus and the caret. */
let lastFocus: { key: string; start: number; end: number } | null = null;
document.addEventListener('focusin', (e) => {
  const t = e.target as HTMLElement;
  lastFocus = t instanceof HTMLTextAreaElement && t.dataset.focus ? { key: t.dataset.focus, start: t.selectionStart, end: t.selectionEnd } : null;
});
document.addEventListener('selectionchange', () => {
  const t = document.activeElement;
  if (t instanceof HTMLTextAreaElement && t.dataset.focus) lastFocus = { key: t.dataset.focus, start: t.selectionStart, end: t.selectionEnd };
});
function refocus(app: App): void {
  const f = lastFocus;
  if (!f || (document.activeElement instanceof HTMLTextAreaElement && document.activeElement.dataset.focus === f.key)) return;
  if (document.activeElement && document.activeElement !== document.body) return;
  const t = app.panel.el.querySelector<HTMLTextAreaElement>(`[data-focus="${f.key}"]`);
  if (t) { t.focus(); t.setSelectionRange(f.start, f.end); }
}

/** "Wersja 1 · 2 · 3": a version is one click; the older ones are read-only. */
function versionBar(app: App, p: SplitPlan): HTMLElement | null {
  const tabs = versionTabs(p);
  if (!tabs.length) return null;
  return h('div', { class: 'split-versions', role: 'group', 'aria-label': 'Wersje planu' }, h('span', { class: 'muted small' }, 'Wersja'),
    ...tabs.map((t) => h('button', { class: 'seg-btn small' + (t.current ? ' on' : ''), type: 'button', 'aria-pressed': String(t.current), 'data-k': 'ver-' + t.n,
      title: t.newest ? 'Najnowsza wersja: tu decydujesz' : 'Starsza wersja: tylko do odczytu', onclick: () => app.split.version(t.id) }, String(t.n))));
}

/** "Podziel osiedle" on an estate's card: opens the plan there is, or orders one (shown from a few files, with the
 *  reason when it cannot be used); a line under it when the last order failed. */
export function splitAction(app: App, areaId: string, path: string, files: number): [HTMLElement | null, HTMLElement | null] {
  const ctl = app.split;
  if (!ctl.available || files < SPLIT_SHOW_FILES) return [null, null];
  const st = ctl.of(path);
  const act = actionOf(files, st.list, st.loading, ctl.busy === 'start');
  if (!act.shown) return [null, null];
  const b = h('button', { class: 'btn split-act', type: 'button', 'data-k': 'split', disabled: !act.enabled, title: act.tip,
    onclick: () => void ctl.act(areaId, act.open?.id ?? null) }, act.label, act.sub ? h('span', { class: 'btn-sub' }, act.sub) : null);
  return [b, st.error ? h('p', { class: 'split-error small', role: 'alert' }, st.error) : null];
}
