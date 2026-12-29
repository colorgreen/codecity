// "Oceń i zaproponuj refaktor": pick an element of the file and a question, Friday's answer (verdict, matrix of parts and
// responsibilities, options), then the chosen options go to Friday (prod mode) or to the clipboard. The window only
// shows: the model is called by Friday.
import type { App } from '../app/app';
import { h, usd } from './dom';
import { icon } from './icons';
import { copyText } from '../logic/clipboard';
import { escStack } from '../logic/escape';
import {
  answered, assessPlan, EFFORT_PL, elementKey, elementName, elementsOf, firstElement, KIND_PL, OPTION_PL, orderMarkdown, orderOf, orderText,
  QUESTIONS, RISK_PL, waiting, type AssessData, type AssessElement, type Assessment, type AssessList, type AssessOption, type AssessRow,
} from '../logic/assess';

const POLL_MS = 5000;

/** The open turn's PR when it changes this file: then its code is assessed instead of the map's commit. */
function prOf(app: App, path: string): { id: string; number: number } | null {
  const t = app.turnCtl.turn;
  if (!t || t.pr.source !== 'friday' || t.pr.number === null || !/^open$/i.test(t.pr.state)) return null;
  return t.steps.some((s) => s.changes.some((c) => c.path === path)) ? { id: t.pr.id, number: t.pr.number } : null;
}

const mark = (a: AssessRow) => waiting(a) ? h('span', { class: 'as-tag' }, 'w toku…') : a.state === 'failed' ? h('span', { class: 'as-tag bad' }, 'nie udała się')
  : a.verdict === 'keep' ? h('span', { class: 'as-tag ok' }, 'zostaw') : h('span', { class: 'as-tag warn' }, 'warto zmienić');

function matrix(d: AssessData): HTMLElement {
  return h('div', { class: 'as-scroll' }, h('table', { class: 'as-matrix', 'aria-label': 'Macierz odpowiedzialności' },
    h('thead', null, h('tr', null, h('th', null, 'Część'), ...d.responsibilities.map((r) => h('th', { title: r.description }, r.name)), h('th', null, 'Co na to wskazuje'))),
    h('tbody', null, ...d.matrix.map((m) => h('tr', { class: m.responsibilities.length > 1 ? 'mixed' : null },
      h('td', { class: 'mono', title: m.cc !== null ? `linia ${m.line}, złożoność ${m.cc}` : null }, m.name),
      ...d.responsibilities.map((r) => { const on = m.responsibilities.includes(r.id); return h('td', { class: 'dot' + (on ? ' on' : '') }, h('span', { 'aria-label': on ? 'tak' : 'nie' }, on ? '●' : '·')); }),
      h('td', { class: 'muted' }, m.responsibilities.length ? m.evidence : 'nieprzypisana'))))));
}

function optionRow(a: Assessment, o: AssessOption, picked: Set<string>, onPick: () => void): HTMLElement {
  const order = orderOf(a, o.id), resp = a.data!.responsibilities.find((r) => r.id === o.responsibility)?.name;
  const box = order ? null : h('input', { type: 'checkbox', checked: picked.has(o.id), onchange: (e: Event) => {
    if ((e.target as HTMLInputElement).checked) picked.add(o.id); else picked.delete(o.id);
    onPick();
  } });
  return h('li', { class: 'as-opt' },
    h('label', { class: 'as-opt-h' }, box, h('b', null, o.title), h('span', { class: 'as-tag' }, OPTION_PL[o.kind] ?? o.kind),
      o.recommended ? h('span', { class: 'as-tag ok' }, 'rekomendacja') : null, o.migration ? h('span', { class: 'as-tag warn' }, 'migracja danych') : null,
      order ? h('span', { class: 'as-tag' }, orderText(order)) : null),
    h('p', null, o.why),
    o.move ? h('p', { class: 'small muted' }, 'do ', h('span', { class: 'mono' }, o.move.dir), ` · powiązane pliki poza domeną: ${o.move.before} → ${o.move.after}`,
      o.move.mutual ? h('b', null, ' · oba katalogi zaczną zależeć od siebie nawzajem') : null) : null,
    h('p', { class: 'small muted' }, [resp, EFFORT_PL[o.effort], RISK_PL[o.risk]].filter(Boolean).join(' · ')),
    o.steps.length ? h('details', null, h('summary', { class: 'small' }, `Kroki (${o.steps.length})`), h('ol', { class: 'small' }, ...o.steps.map((s) => h('li', null, s)))) : null);
}

/** `only`: that element (a data shape's card) instead of a choice among the file's elements. */
export async function openAssessDialog(app: App, path: string, only?: AssessElement): Promise<void> {
  document.querySelector('.modal-back.as-modal')?.remove();
  const key = app.key, pr = prOf(app, path), src = app.source;
  let list: AssessList | null = null, busy = false, timer = 0;
  let els: AssessElement[] = only ? [only] : elementsOf(path, null, []);
  let chosen = els[0];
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
    try { a = await src.assessment!(key, id); } catch (e) { if (alive()) say((e as Error).message, 'err'); return; }
    if (!alive()) return;
    result(a);
    if (waiting(a)) timer = window.setTimeout(() => void show(id), POLL_MS);
  }

  const backBtn = () => h('button', { class: 'btn', type: 'button', onclick: () => { clearTimeout(timer); say(''); void menu(); } }, '‹ Inny element');

  function result(a: Assessment): void {
    const head = h('p', { class: 'as-head' }, h('b', { class: a.symbol ? 'mono' : null }, elementName(a)), h('span', { class: 'muted' }, ` · ${KIND_PL[a.kind]}${a.focus ? ' · ' + (OPTION_PL[a.focus] ?? a.focus) : ''} `), mark(a));
    const again = list?.enabled && !waiting(a) ? h('button', { class: 'btn', type: 'button', title: 'Nowe wywołanie AI dla tego samego elementu',
      onclick: () => void start(a, a.focus, true) }, a.state === 'failed' ? 'Spróbuj ponownie' : 'Oceń od nowa') : null;
    if (waiting(a) || !a.data) {
      body.replaceChildren(head, h('p', { class: waiting(a) ? 'muted' : 'err' }, waiting(a)
        ? (a.state === 'queued' ? 'Ocena czeka na runnera Friday.' : 'Friday czyta kod i ocenia.') + ' Możesz zamknąć okno: wynik zostanie przy tym pliku.'
        : `Ocena się nie udała: ${a.error ?? 'brak danych'}`));
      foot.replaceChildren(backBtn(), h('span', { class: 'spacer' }), again ?? '');
      return;
    }
    const d = a.data, picked = new Set(d.options.filter((o) => o.recommended && !orderOf(a, o.id)).map((o) => o.id));
    const free = d.options.some((o) => !orderOf(a, o.id));
    const note = h('textarea', { class: 'ask-text', rows: 2, maxlength: 2000, 'aria-label': 'Polecenie do refaktoru', placeholder: 'Własne polecenie (opcjonalnie)' }) as HTMLTextAreaElement;
    const impl = h('input', { type: 'checkbox' }) as HTMLInputElement;
    // the options' order, not the order of clicks
    const ids = () => d.options.map((o) => o.id).filter((x) => picked.has(x));
    const go = app.prod.on
      ? h('button', { class: 'btn primary prod-act', type: 'button', onclick: async () => {
        if (await app.prod.run(assessPlan(a, ids(), note.value, impl.checked, app.prod.status))) await show(a.id);
      } }, 'Zleć wybrane we Friday')
      : h('button', { class: 'btn primary', type: 'button', title: 'Tryb prod jest wyłączony: skopiuj treść i wklej jako nowe zgłoszenie', onclick: async () => {
        const failed = (await copyText(orderMarkdown(a, ids(), note.value))) === 'failed';
        say(failed ? 'Przeglądarka nie pozwoliła skopiować.' : 'Skopiowano wybrane opcje. Nic nie zostało wysłane.', failed ? 'err' : 'ok');
      } }, 'Kopiuj wybrane');
    const sync = () => { go.disabled = !picked.size; };
    body.replaceChildren(head,
      a.atHead === false ? h('p', { class: 'as-stale' }, 'To ocena starszego commita: kod mógł się już zmienić.') : '',
      h('p', null, h('b', null, a.summary)),
      h('ul', { class: 'as-reasons' }, ...d.reasons.map((r) => h('li', null, r.text, r.line !== null ? h('span', { class: 'muted small' }, ` · linia ${r.line}`) : null))),
      d.matrix.length ? h('details', { open: d.responsibilities.length > 1 }, h('summary', null, h('b', null, `Odpowiedzialności (${d.responsibilities.length})`)), matrix(d)) : '',
      d.options.length ? h('ul', { class: 'as-opts', 'aria-label': 'Opcje' }, ...d.options.map((o) => optionRow(a, o, picked, sync))) : '',
      free ? note : '',
      free && app.prod.on ? h('label', { class: 'small' }, impl, ' Od razu zleć implementację') : '');
    sync();
    foot.replaceChildren(backBtn(), again ?? '', h('span', { class: 'spacer' }), free ? go : '');
  }

  async function menu(): Promise<void> {
    try { list = await src.assessments!(key, path); } catch (e) { if (alive()) body.replaceChildren(h('p', { class: 'err' }, (e as Error).message)); return; }
    if (!alive()) return;
    const asks = h('div', { class: 'as-asks', role: 'group', 'aria-label': 'Pytanie do AI' });
    const render = () => asks.replaceChildren(...QUESTIONS[chosen.kind].map((q, i) => h('button', { class: 'btn' + (i ? '' : ' primary'), type: 'button', onclick: () => void start(chosen, q.focus) }, q.label)));
    const pick = els.length > 1 ? h('select', { class: 'as-pick', 'aria-label': 'Element do oceny', onchange: (e: Event) => { chosen = els[(e.target as HTMLSelectElement).selectedIndex]; render(); } },
      ...els.map((e) => h('option', { selected: e === chosen }, `${KIND_PL[e.kind]}: ${elementName(e)}${e.line ? ' :' + e.line : ''}`))) : null;
    render();
    const mine = only ? list.items.filter((a) => elementKey(a) === elementKey(only)) : list.items;
    body.replaceChildren(
      list.enabled ? h('p', null, 'AI we Friday rozpisze odpowiedzialności i zaproponuje opcje. Nic nie zmienia w kodzie: sam wybierasz, co wykonać.') : h('p', { class: 'err' }, list.reason ?? 'Oceny są wyłączone.'),
      list.enabled ? h('div', { class: 'as-new' }, pick, asks) : '',
      list.enabled && list.avgUsd !== null ? h('p', { class: 'small muted' }, `Koszt modelu: średnio ${usd(list.avgUsd)} za ocenę.`) : '',
      mine.length ? h('div', null, h('h3', null, 'Oceny tego ' + (only ? 'elementu' : 'pliku')), h('ul', { class: 'as-list' }, ...mine.map((a) => h('li', null,
        h('button', { class: 'as-item', type: 'button', onclick: () => void show(a.id) }, h('span', null, elementName(a), h('span', { class: 'muted' },
          `${a.focus ? ' · ' + (OPTION_PL[a.focus] ?? a.focus) : ''}${a.number !== null ? ` · PR #${a.number}` : ''}${a.atHead === false ? ' · starszy commit' : ''}`)), mark(a)))))) : '');
    foot.replaceChildren(h('span', { class: 'spacer' }), h('button', { class: 'btn rf-close', type: 'button', onclick: () => close() }, 'Zamknij'));
  }

  if (!only) {
    const symbols = await src.symbols?.(key).catch(() => null) ?? null;      // without them: the whole file and its data shapes
    if (!alive()) return;
    els = elementsOf(path, symbols, app.world?.shapes ?? []);
    chosen = firstElement(els, app.codeAt?.name ?? null);
  }
  await menu();
}
