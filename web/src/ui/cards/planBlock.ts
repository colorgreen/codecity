// "Zmiany planu": what a PR changes in the plan of the town, in the turn cards. Flagged new dependencies (a cycle, a
// forbidden direction) and resource uses that bypass the logic stay in view as warnings (at most three); every
// dependency, endpoint and resource use in the change colours waits in "Więcej"; each entry flies to its place. When the server could not compare
// the plan, its note says so (never an empty block that would read as "no changes").
import type { App } from '../../app/app';
import type { PlanChanges, PlanDependency, PlanEndpoint, PlanResource, Turn } from '../../types';
import { h } from '../dom';
import { icon } from '../icons';
import { link } from '../panel';
import { group } from './brief';
import { changeDot, methodChip } from './common';
import { dependencySentence, endpointWhich, isForbidden, isWarning, planCounts, planShown, planState, resourceSentence, warningOrder } from '../../logic/planChanges';

const EP_STATUS = { added: 'nowa', removed: 'usunięta', modified: 'zmieniona' } as const;
const BASIS_NOTE: Record<string, string> = { scenario: 'Plan porównany na scenariuszu (dane przykładowe).' };

/** Counts in the change colours (and the warnings), as a compact legend. */
export function planLegend(p: PlanChanges | null): HTMLElement | null {
  if (planState(p) !== 'changes') return null;
  const n = planCounts(p);
  const item = (st: 'added' | 'removed' | 'modified', label: string) => h('li', { class: n[st] ? '' : 'zero', title: `${label}: ${n[st]}` },
    changeDot(planShown(st)), h('span', { class: 'lg-l' }, label + ' '), h('b', null, String(n[st])));
  return h('ul', { class: 'ch-legend plan-legend', 'aria-label': 'Zmiany planu' },
    h('li', { class: 'pl-title' }, 'plan:'),
    item('added', 'nowe'), item('removed', 'usunięte'), item('modified', 'zmienione'),
    n.warnings ? h('li', { class: 'pl-warn', title: `Ostrzeżenia planu: ${n.warnings}` }, h('span', { class: 'ico-wrap', html: icon('alert') }), h('span', { class: 'lg-l' }, 'ostrzeżenia '), h('b', null, String(n.warnings))) : null);
}

/** "Zmiany planu" split for a card: the head (warnings, at most three, or one line of state) stays in the default
 *  view; the full lists and the map note go to "Więcej". The counts live in the turn bar's legend. */
export function planBlock(app: App, t: Turn): { head: HTMLElement | null; more: HTMLElement | null } {
  const p = t.plan, state = planState(p);
  if (state === 'none' || !p) return { head: null, more: null };
  if (state === 'unavailable') {
    return { head: h('p', { class: 'plan-unavail', title: 'To nie znaczy, że PR nie zmienia zależności: tego po prostu nie wiadomo.' }, h('span', { class: 'ico-wrap', html: icon('alert') }), ' ',
      'Nie da się porównać planu dla tego PR', p.note ? ': ' + p.note : '.'), more: null };
  }
  if (state === 'empty') {
    return { head: h('p', { class: 'muted small' }, 'Plan bez zmian: żadnej nowej zależności, furtki ani użycia zasobu.', BASIS_NOTE[p.basis] ? ' ' + BASIS_NOTE[p.basis] : ''), more: null };
  }
  const idx = app.idx!;
  const name = (id: string) => idx.area(id)?.name ?? id;
  const focus = app.turnCtl.planFocus;
  const fly = (key: string) => () => app.turnCtl.focusPlan(focus === key ? null : key);
  // broken rules of the owner first, then the worst flag; a warning opens the dependency's card (with the decision)
  const warnDeps = warningOrder(p).map((i) => ({ d: p.dependencies[i], i }));
  const open = (i: number) => () => app.turnCtl.openDependency(i);
  const warnRes = p.resources.map((r, i) => ({ r, i })).filter(({ r }) => r.status === 'added' && r.flags.includes('bypass'));
  // the step that holds the cargo changes, for the endpoints whose schemas change
  const cargoStep = t.steps.findIndex((s) => s.changes.some((c) => c.shapeIds?.length));
  const depRow = (d: PlanDependency, i: number) => h('li', { class: `plan-row${focus === 'd' + i ? ' on' : ''}${isWarning(d) ? ' warn' : ''}${isForbidden(d) ? ' forbidden' : ''}` },
    changeDot(planShown(d.status)), ' ',
    link(dependencySentence(d, name), open(i), 'Karta zależności: decyzja i miejsce na mapie'),
    d.status !== 'removed' && d.importsAfter ? h('span', { class: 'muted small' }, ` · ${d.importsAfter} ${d.importsAfter === 1 ? 'import' : 'importów'}`) : null,
    d.examples.length && focus === 'd' + i ? h('div', { class: 'muted small mono plan-ex' }, ...d.examples.slice(0, 2).map((e) => h('div', null, `${e.from} → ${e.to}`))) : null);
  const epRow = (e: PlanEndpoint) => {
    const g = e.gateId ? idx.gates.get(e.gateId) : undefined;
    return h('li', { class: 'plan-row' }, changeDot(planShown(e.status)), ' ', methodChip(e.method), ' ',
      g ? link(e.path, () => app.select({ t: 'g', id: g.id }), `Furtka w bramie ${g.name}`, 'path') : h('span', { class: 'mono' }, e.path),
      h('span', { class: 'muted small' }, ` · ${EP_STATUS[e.status]}${endpointWhich(e) && e.status !== 'removed' ? ', ' + endpointWhich(e) : ''}`),
      (e.request || e.response) && e.status !== 'removed' && cargoStep >= 0
        ? h('div', { class: 'small' }, link('Zmiany ładunków', () => app.turnCtl.setStep(cargoStep), 'Krok budowy ze zmianami kształtów danych')) : null);
  };
  const resRow = (r: PlanResource, i: number) => h('li', { class: `plan-row${focus === 'r' + i ? ' on' : ''}${r.flags.includes('bypass') && r.status === 'added' ? ' warn' : ''}` },
    changeDot(planShown(r.status)), ' ', r.points.length >= 2 ? link(resourceSentence(r, name(r.areaId)), fly('r' + i), 'Pokaż na mapie')
      : h('span', null, resourceSentence(r, name(r.areaId))));
  const warnings = [...warnDeps.map(({ d, i }) => ({ text: dependencySentence(d, name), go: open(i), forbidden: isForbidden(d), title: 'Karta zależności: decyzja i miejsce na mapie' })),
    ...warnRes.map(({ r, i }) => ({ text: resourceSentence(r, name(r.areaId)), go: fly('r' + i), forbidden: false, title: 'Pokaż na mapie' }))];
  const n = planCounts(p);
  const total = n.added + n.removed + n.modified;
  const head = h('div', { class: 'plan-head' },
    warnings.length ? null : h('p', { class: 'muted small' }, `Plan: ${total} ${total === 1 ? 'zmiana' : 'zmian'}, bez ostrzeżeń.`),
    ...warnings.slice(0, 3).map((w) => h('button', { class: 'warn-row plan-warn' + (w.forbidden ? ' forbidden' : ''), type: 'button', onclick: w.go, title: w.title },
      h('span', { class: 'ico-wrap', html: icon(w.forbidden ? 'barrier' : 'alert') }), ' ', w.text)),
    warnings.length > 3 ? h('p', { class: 'muted small' }, `i ${warnings.length - 3} ${warnings.length - 3 === 1 ? 'ostrzeżenie' : 'ostrzeżeń'} więcej w „Więcej”`) : null);
  const more = group('Zmiany planu',
    p.dependencies.length ? h('h4', null, `Zależności (${p.dependencies.length})`) : null,
    p.dependencies.length ? h('ul', { class: 'changes' }, ...p.dependencies.map(depRow)) : null,
    p.endpoints.length ? h('h4', null, `Furtki (${p.endpoints.length})`) : null,
    p.endpoints.length ? h('ul', { class: 'changes' }, ...p.endpoints.map(epRow)) : null,
    p.resources.length ? h('h4', null, `Zasoby (${p.resources.length})`) : null,
    p.resources.length ? h('ul', { class: 'changes' }, ...p.resources.map(resRow)) : null,
    h('p', { class: 'muted small' }, 'Przykładowe pliki pokazują się po kliknięciu zależności.', BASIS_NOTE[p.basis] ? ' ' + BASIS_NOTE[p.basis] : ''));
  // the map's "+N ostrzeżeń" sign opens "Więcej" here
  more?.classList.add('plan-more');
  return { head, more };
}
