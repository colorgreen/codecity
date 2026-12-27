// "Jak pracował agent": the block at the top of the turn panel. The framework's records about how the change was
// made (outcome, cost, fixups, failed work, files given back, estates against the median) and each observation as a
// row with a neutral-violet marker (the worst three; the rest folded). Observations need no decision and are not
// counted as open findings.
import type { App } from '../../app/app';
import type { Outcome, Turn, TurnEvent } from '../../types';
import { h, plural } from '../dom';
import { icon } from '../icons';
import { splitEvents } from '../../logic/turnRules';
import { dec1 } from '../../logic/insights';
import { usdShort } from '../where';
import { allList, topList } from './brief';

export const AGENT_KIND: Record<string, string> = {
  'given-back': 'oddane pliki', 'tests-touched': 'testy osłabione', rework: 'wiele poprawek', scattered: 'rozlana zmiana',
  lookalike: 'podobny plik', costly: 'drogo', 'flagged-flow': 'podejrzana zależność',
};
export const OUTCOME_CHIP: Record<Outcome, { label: string; icon: string }> = {
  clean: { label: 'czysto', icon: 'accept' }, rework: { label: 'z poprawkami', icon: 'fix' }, trouble: { label: 'kłopoty', icon: 'cross' },
};
export const AGENT_COLOR = '#7a68a6';

export function outcomeChip(o: Outcome | null | undefined): HTMLElement | null {
  if (!o) return null;
  const c = OUTCOME_CHIP[o];
  return h('span', { class: 'chip outcome o-' + o, title: 'jak poszło agentom' }, h('span', { class: 'ico-wrap', html: icon(c.icon) }), c.label);
}

function obsRow(app: App, e: TurnEvent): HTMLElement {
  return h('li', { class: 'obs-row sev-' + e.severity + (app.sel?.t === 'ev' && app.sel.id === e.id ? ' on' : '') },
    h('button', { class: 'obs-btn', type: 'button', title: e.detail || e.title, onclick: () => app.select({ t: 'ev', id: e.id }) },
      h('span', { class: 'obs-mk', 'aria-hidden': 'true' }),
      h('span', { class: 'obs-main' }, h('span', { class: 'obs-title' }, e.title), h('span', { class: 'obs-kind' }, AGENT_KIND[e.kind] ?? e.kind)),
      e.severity === 'bad' ? h('span', { class: 'obs-sev', title: 'poważne' }, '!') : null));
}

/** The block, or null for a turn without framework records and without observations. */
export function agentBlock(app: App, t: Turn): HTMLElement | null {
  const { observations } = splitEvents(t.events);
  const a = t.agent;
  if (!a && !observations.length) return null;
  const facts: (string | null)[] = a ? [
    `koszt ${usdShort(a.costUsd)}`, `${dec1(a.fixups)} ${plural(Math.round(a.fixups), 'poprawka', 'poprawki', 'poprawek')}`,
    a.failedWork ? `nieudane prace: ${dec1(a.failedWork)}` : null, a.givenBack ? `oddane pliki: ${a.givenBack}` : null,
    `osiedla: ${a.estates} (mediana ${dec1(a.medianEstates)})`,
  ] : [];
  return h('section', { class: 'agent-block' },
    h('div', { class: 'ab-head' }, h('h3', { title: 'Obserwacje nie wymagają decyzji i nie blokują odbioru.' }, 'Jak pracował agent'), a ? outcomeChip(a.outcome) : null),
    facts.length ? h('p', { class: 'ab-facts' }, ...facts.filter(Boolean).map((f) => h('span', null, f!))) : null,
    observations.length ? topList('Obserwacje', observations, (e) => obsRow(app, e), { which: 'najpoważniejsze', cls: 'obs-list' }) : null,
    allList('Obserwacje', observations, (e) => obsRow(app, e), 3, 200, 'obs-list'));
}
