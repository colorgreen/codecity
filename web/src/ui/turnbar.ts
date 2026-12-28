// Turn bar: phase stepper and the controls of the current phase.
import type { App } from '../app/app';
import type { Phase } from '../types';
import { h, plural, usd } from './dom';
import { canFinish, crewsLeft, PHASES } from '../logic/turnRules';
import { changeDot } from './cards/common';
import { icon } from './icons';
import { planCounts } from '../logic/planChanges';
import { CHANGE_STYLE, SHOWN, changeCounts } from '../logic/changes';
import type { Change } from '../types';

/** The four change colours as dots with their counts only (zero counts left out). */
function compactCounts(changes: Change[]): HTMLElement {
  const n = changeCounts(changes);
  return h('ul', { class: 'ch-legend tb-ch', 'aria-label': 'Zmiany w kolorach' }, ...SHOWN.filter((s) => n[s]).map((s) =>
    h('li', { title: `${CHANGE_STYLE[s].plural}: ${n[s]}` }, changeDot(s), h('b', null, String(n[s])))));
}

const PHASE_LABEL: Record<Phase, string> = { build: 'Budowa', inspect: 'Inspekcja', result: 'Po rundzie', accepted: 'Odebrane' };
const NOTE_KEY = 'codecity:local-note-seen';

export class TurnBar {
  el: HTMLElement;

  constructor(root: HTMLElement, private app: App) {
    this.el = h('section', { class: 'turnbar', hidden: true, 'aria-label': 'Tura' });
    root.append(this.el);
  }

  render(): void {
    const tc = this.app.turnCtl, t = tc.turn;
    this.el.hidden = !t;
    document.body.classList.toggle('in-turn', !!t);
    if (!t) return;
    // the way out of the turn, in every phase and on phones too: back to the town, the camera stays
    const exit = h('button', { class: 'tb-exit', type: 'button', title: 'Zakończ przegląd PR i wróć do mapy (Esc dwa razy)', 'aria-label': 'Zakończ przegląd PR',
      onclick: () => tc.leave() }, h('span', { class: 'ico-wrap', html: icon('close') }), h('span', { class: 'tb-exit-l' }, 'Zakończ przegląd'));
    const cur = PHASES.indexOf(t.phase);
    const stepper = h('ol', { class: 'stepper' }, ...PHASES.map((p, i) =>
      h('li', { class: i < cur ? 'done' : i === cur ? 'on' : '', 'aria-current': i === cur ? 'step' : undefined }, h('span', { class: 'dot' }, String(i + 1)), PHASE_LABEL[p])));
    const btn = (label: string, f: () => void, cls = '', extra: Record<string, string | boolean> = {}) =>
      h('button', { class: 'btn ' + cls, type: 'button', onclick: f, ...extra }, label);
    const row: (Node | null)[] = [];
    // prod mode: a button that sends to Friday has a red marker, one that stays here says so (ui/prodMode.ts)
    const prodPlan = (p: Phase) => this.app.prod.planFor(p);
    const prodCls = (p: Phase) => { const pl = prodPlan(p); return !pl ? '' : pl.steps.length ? ' prod-act' : ' local-only'; };
    const prodTip = (p: Phase) => { const pl = prodPlan(p); return !pl ? '' : pl.steps.length ? ' · wyśle do Friday (po potwierdzeniu)' : ` · tylko w Code City: ${pl.localReason ?? ''}`; };
    const s = t.summary;
    const wholeBtn = () => btn('Cały PR', () => tc.showWhole(), t.phase === 'build' && tc.whole ? 'on' : '',
      { title: 'Wszystkie zmiany PR naraz, w kolorach (C)', 'aria-pressed': String(t.phase === 'build' && tc.whole) });
    // a refactor proposal: "Przed | Po" (today's town with the changes, the town after the PR)
    const po = tc.view === 'po';
    const phases = t.events.length > 0 || t.phase !== 'build';
    const viewSwitch = t.after ? h('div', { class: 'mode-switch tb-view', role: 'group', 'aria-label': 'Przed albo po zmianie (P)' },
      ...(['przed', 'po'] as const).map((v) => h('button', { class: 'seg-btn' + (tc.view === v ? ' on' : ''), type: 'button', onclick: () => void tc.setView(v),
        'aria-pressed': String(tc.view === v), disabled: tc.viewLoading,
        title: v === 'po' ? 'Miasto po tej propozycji (P)' : 'Dzisiejsze miasto ze zmianami propozycji (P)' }, v === 'po' ? 'Po' : 'Przed'))) : null;
    if (viewSwitch) row.push(viewSwitch);
    if (t.phase === 'build') {
      // one line: the counts in the four colours (and the plan's warnings) + the step buttons; the rest is in the card
      const st = tc.whole ? null : t.steps[tc.step];
      const upto = tc.whole ? t.steps.flatMap((x) => x.changes) : t.steps.filter((x) => x.index <= tc.step).flatMap((x) => x.changes);
      const warn = tc.planOnMap ? planCounts(t.plan).warnings : 0;
      row.push(
        h('div', { class: 'caption tb-counts' },
          st && !po ? h('strong', { title: st.title }, `Krok ${tc.step + 1}/${t.steps.length}`) : null,
          compactCounts(upto),
          warn ? h('span', { class: 'tb-warn', title: `Ostrzeżenia planu: ${warn} (lista w karcie)` }, h('span', { class: 'ico-wrap', html: icon('alert') }), String(warn)) : null),
        h('div', { class: 'ctrls' },
          // "Po" is the town after the whole change: no steps there; a turn without findings has no phases to move through
          po ? null : wholeBtn(),
          po ? null : btn('Wstecz', () => tc.prev(), '', { disabled: tc.whole, title: t.after ? 'Poprzedni krok ([)' : 'Poprzedni krok (P)' }),
          po ? null : btn(tc.autoPlaying ? 'Pauza' : 'Auto', () => tc.toggleAuto(), '', { title: 'Odtwarzaj kroki (Spacja)', 'aria-pressed': String(tc.autoPlaying) }),
          po ? null : btn(tc.whole ? 'Krok 1' : 'Dalej', () => tc.next(), '', { disabled: !tc.whole && tc.step >= t.steps.length - 1, title: 'Następny krok (N)' }),
          phases ? btn('Do inspekcji', () => void tc.toPhase('inspect'), 'primary', { disabled: tc.busy }) : null));
    } else if (t.phase === 'inspect') {
      const left = crewsLeft(t);
      const crews = h('span', { class: 'crews', title: 'Ekipy do poprawek w tej rundzie' },
        ...Array.from({ length: t.budget.crews }, (_, i) => h('span', { class: 'crew' + (i < left ? ' free' : '') })),
        ` ${left}/${t.budget.crews} ${plural(t.budget.crews, 'ekipa', 'ekipy', 'ekip')} wolne`);
      row.push(
        h('div', { class: 'caption tally' }, crews,
          t.budget.avgFixupUsd !== null ? h('span', { class: 'muted', title: 'Średni rzeczywisty koszt jednej rundy poprawek (z Friday)' }, ` · runda poprawek ≈ ${usd(t.budget.avgFixupUsd)}`) : null,
          h('span', null, ` · otwarte: ${s.open}`), h('span', { class: 'muted' }, ` · ekipa ${s.fixed} · remont ${s.deferred} · przyjęte ${s.accepted}`)),
        h('div', { class: 'ctrls' },
          wholeBtn(),
          btn('Zgłoszenia', () => { this.app.sel = null; tc.panelDismissed = false; this.app.sync(); }, '', { title: 'Lista zgłoszeń' }),
          btn('Zakończ turę', () => void tc.toPhase('result'), 'primary' + prodCls('result'), {
            disabled: !canFinish(t) || tc.busy || this.app.prod.busy, title: (canFinish(t) ? 'Przejdź do wyników' : `Najpierw zdecyduj o ${s.open} ${plural(s.open, 'zgłoszeniu', 'zgłoszeniach', 'zgłoszeniach')}`) + prodTip('result') })));
    } else if (t.phase === 'result') {
      row.push(
        h('div', { class: 'caption' }, `Naprawione: ${s.fixed} · odłożone: ${s.deferred} · przyjęte: ${s.accepted}`),
        h('div', { class: 'ctrls' }, wholeBtn(), btn('Odbierz budowę', () => void tc.toPhase('accepted'), 'primary' + prodCls('accepted'), { disabled: tc.busy || this.app.prod.busy, title: 'Odbierz budowę' + prodTip('accepted') })));
    } else {
      row.push(
        h('div', { class: 'caption' }, `Budowa odebrana. Remontów do zrobienia: ${s.deferred}, przyjętego ryzyka: ${s.accepted}.`),
        h('div', { class: 'ctrls' }, wholeBtn(), btn('Zagraj jeszcze raz', () => void tc.reset(), 'primary', { disabled: tc.busy })));
    }
    const pr = t.pr;
    const title = h('div', { class: 'tb-title' }, h('span', { class: 'pr-num' }, pr.number ? '#' + pr.number : 'hipot.'), ' ', pr.title);
    // the build phase is one line: the PR's name and the phases are in the card above it
    const phaseTag = h('span', { class: 'tb-phase', title: PHASES.map((p) => PHASE_LABEL[p]).join(' › ') }, `${cur + 1}/${PHASES.length} ${PHASE_LABEL[t.phase]}`);
    let note: HTMLElement | null = null;
    // a proposal has nothing to decide that could be mistaken for Friday's decisions
    if (this.app.prod.on && phases && t.phase !== 'accepted') {
      // prod mode: always said, it decides whether a click reaches Friday
      note = h('p', { class: 'local-note prod-note' }, this.app.prod.note());
    } else if (!localStorage.getItem(NOTE_KEY) && !t.after && phases) {
      note = h('p', { class: 'local-note' }, this.app.prod.note() + ' ',
        h('button', { class: 'link', type: 'button', onclick: () => { localStorage.setItem(NOTE_KEY, '1'); this.render(); } }, 'Rozumiem'));
    }
    if (t.phase === 'build') {
      this.el.classList.add('slim');
      this.el.classList.toggle('tb-proposal', !!t.after);
      this.el.replaceChildren(h('div', { class: 'tb-row' }, h('span', { class: 'pr-num' }, pr.number ? '#' + pr.number : 'hipot.'), phases ? phaseTag : null, ...row, exit), note ?? '');
      return;
    }
    this.el.classList.remove('slim', 'tb-proposal');
    this.el.replaceChildren(h('div', { class: 'tb-top' }, title, stepper, exit), h('div', { class: 'tb-row' }, ...row), note ?? '');
  }
}
