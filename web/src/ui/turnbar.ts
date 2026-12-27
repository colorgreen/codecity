// Turn bar: phase stepper and the controls of the current phase.
import type { App } from '../app/app';
import type { Phase } from '../types';
import { h, num, plural, usd } from './dom';
import { canFinish, crewsLeft, PHASES } from '../logic/turnRules';
import { changeLegend } from './cards/common';
import { planLegend } from './cards/planBlock';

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
    const cur = PHASES.indexOf(t.phase);
    const stepper = h('ol', { class: 'stepper' }, ...PHASES.map((p, i) =>
      h('li', { class: i < cur ? 'done' : i === cur ? 'on' : '', 'aria-current': i === cur ? 'step' : undefined }, h('span', { class: 'dot' }, String(i + 1)), PHASE_LABEL[p])));
    const btn = (label: string, f: () => void, cls = '', extra: Record<string, string | boolean> = {}) =>
      h('button', { class: 'btn ' + cls, type: 'button', onclick: f, ...extra }, label);
    const row: (Node | null)[] = [];
    const s = t.summary;
    const wholeBtn = () => btn('Cały PR', () => tc.showWhole(), t.phase === 'build' && tc.whole ? 'on' : '',
      { title: 'Wszystkie zmiany PR naraz, w kolorach (C)', 'aria-pressed': String(t.phase === 'build' && tc.whole) });
    if (t.phase === 'build') {
      const all = t.steps.flatMap((x) => x.changes);
      const st = tc.whole ? null : t.steps[tc.step];
      const list = st ? st.changes : all;
      const adds = list.reduce((a, c) => a + (c.additions ?? 0), 0);
      const dels = list.reduce((a, c) => a + (c.deletions ?? 0), 0);
      const lines = h('span', { class: 'muted' }, ` · ${list.length} ${plural(list.length, 'zmiana', 'zmiany', 'zmian')} `, h('span', { class: 'add' }, '+' + num(adds)), ' ', h('span', { class: 'del' }, '−' + num(dels)));
      row.push(
        h('div', { class: 'caption' },
          tc.whole
            ? [h('strong', null, 'Cały PR: '), `${t.steps.length} ${plural(t.steps.length, 'krok', 'kroki', 'kroków')}`, changeLegend(all), lines, planLegend(t.plan)]
            : [h('strong', null, `Krok ${tc.step + 1}/${t.steps.length}: `), st ? st.title : 'brak kroków',
              changeLegend(t.steps.filter((x) => x.index <= tc.step).flatMap((x) => x.changes)), st ? lines : null, planLegend(t.plan)]),
        h('div', { class: 'ctrls' },
          wholeBtn(),
          btn('Wstecz', () => tc.prev(), '', { disabled: tc.whole, title: 'Poprzedni krok (P)' }),
          btn(tc.autoPlaying ? 'Pauza' : 'Auto', () => tc.toggleAuto(), '', { title: 'Odtwarzaj kroki (Spacja)', 'aria-pressed': String(tc.autoPlaying) }),
          btn(tc.whole ? 'Krok 1' : 'Dalej', () => tc.next(), '', { disabled: !tc.whole && tc.step >= t.steps.length - 1, title: 'Następny krok (N)' }),
          btn('Do inspekcji', () => void tc.toPhase('inspect'), 'primary', { disabled: tc.busy })));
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
          btn('Zakończ turę', () => void tc.toPhase('result'), 'primary', {
            disabled: !canFinish(t) || tc.busy, title: canFinish(t) ? 'Przejdź do wyników' : `Najpierw zdecyduj o ${s.open} ${plural(s.open, 'zgłoszeniu', 'zgłoszeniach', 'zgłoszeniach')}` })));
    } else if (t.phase === 'result') {
      row.push(
        h('div', { class: 'caption' }, `Naprawione: ${s.fixed} · odłożone: ${s.deferred} · przyjęte: ${s.accepted}`),
        h('div', { class: 'ctrls' }, wholeBtn(), btn('Odbierz budowę', () => void tc.toPhase('accepted'), 'primary', { disabled: tc.busy })));
    } else {
      row.push(
        h('div', { class: 'caption' }, `Budowa odebrana. Remontów do zrobienia: ${s.deferred}, przyjętego ryzyka: ${s.accepted}.`),
        h('div', { class: 'ctrls' }, wholeBtn(), btn('Zagraj jeszcze raz', () => void tc.reset(), 'primary', { disabled: tc.busy })));
    }
    const pr = t.pr;
    const title = h('div', { class: 'tb-title' }, h('span', { class: 'pr-num' }, pr.number ? '#' + pr.number : 'hipot.'), ' ', pr.title);
    let note: HTMLElement | null = null;
    if (!localStorage.getItem(NOTE_KEY)) {
      note = h('p', { class: 'local-note' }, 'Decyzje zapisują się tylko tutaj, nie trafiają do Friday. ',
        h('button', { class: 'link', type: 'button', onclick: () => { localStorage.setItem(NOTE_KEY, '1'); this.render(); } }, 'Rozumiem'));
    }
    this.el.replaceChildren(h('div', { class: 'tb-top' }, title, stepper), h('div', { class: 'tb-row' }, ...row), note ?? '');
  }
}
