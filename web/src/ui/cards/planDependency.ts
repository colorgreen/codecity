// Card of a dependency of the open PR's plan (reached from a warning in the turn card or a sign on the map): what the
// PR does to this direction, why it is flagged (a broken rule of the owner first), and the owner's decision about the
// direction ("Dopuszczam" / "Zakazuję"), the same as on a flow of the map. Files and the current flow in "Więcej".
import type { App } from '../../app/app';
import type { Flow, FlowFlag, PlanDependency } from '../../types';
import { h, plural } from '../dom';
import { link } from '../panel';
import { actions, button, group, more, reasons, verdict } from './brief';
import { aLink } from './common';
import { FLAG_LABEL, FLAG_WHY } from '../../logic/flows';
import { dependencySentence, isForbidden, isWarning, PLAN_FLAG_TEXT, worstFlags } from '../../logic/planChanges';
import { flowTitle, ruleBlock } from './flow';

const imports = (n: number) => `${n} ${plural(n, 'import', 'importy', 'importów')}`;

/** The flow the owner decides about: the existing one between the pair, or the direction the PR creates. */
export function dependencyFlow(app: App, d: PlanDependency): Flow {
  const flows = app.world!.flows;
  const found = (d.flowId ? flows.find((f) => f.id === d.flowId) : undefined)
    ?? flows.find((f) => f.fromAreaId === d.fromAreaId && f.toAreaId === d.toAreaId);
  if (found) return found;
  const flags = d.flags.filter((f): f is FlowFlag => f !== 'forbidden');
  return { id: 'pd:' + d.fromAreaId + '>' + d.toAreaId, fromAreaId: d.fromAreaId, toAreaId: d.toAreaId, fromCityId: d.fromCityId, toCityId: d.toCityId,
    imports: d.importsAfter, wiring: 0, calls: 0, cargo: [], points: d.points, segments: d.segments, flags, reverse: null };
}

export function planDependencyCard(app: App, id: string): boolean {
  const t = app.turnCtl.turn, d = t?.plan?.dependencies[Number(id)];
  if (!t || !d) return false;
  const idx = app.idx!;
  const name = (a: string) => idx.area(a)?.name ?? a;
  const flow = dependencyFlow(app, d);
  const existing = app.world!.flows.some((f) => f.id === flow.id);
  const forbidden = isForbidden(d);
  const flags = worstFlags(d.flags);
  const tone = forbidden ? 'bad' : isWarning(d) ? 'warn' : 'info';
  const head = forbidden ? 'Łamie Twoją regułę: zakazane w planie' : isWarning(d) ? `Ostrzeżenie: ${PLAN_FLAG_TEXT[flags[0]]}`
    : d.status === 'added' ? 'Nowa zależność' : d.status === 'removed' ? 'Zależność znika' : 'Zależność się zmienia';
  const rule = app.plan.rule(d);
  const why = flags.map((f) => f === 'forbidden'
    ? h('span', null, h('b', null, 'Twoja reguła: '), `zakazałeś kierunku ${name(d.fromAreaId)} → ${name(d.toAreaId)}${rule?.note ? ` („${rule.note}”)` : ''}, a ten PR dokłada tu importy.`)
    : h('span', null, h('b', null, FLAG_LABEL[f] + ': '), FLAG_WHY[f]));
  const change = d.status === 'added' ? `PR dodaje ${imports(d.importsAfter)}` : d.status === 'removed' ? `PR usuwa ${imports(d.importsBefore)}`
    : `Importy: ${d.importsBefore} → ${d.importsAfter}`;
  const content: (Node | null)[] = [
    verdict(head, tone),
    reasons([...why, d.status === 'removed' || !flags.length ? change : null]),
    ruleBlock(app, flow),
    actions(button('Wróć do PR', () => app.deselect(), { title: 'Karta całego PR' }),
      existing ? button('Obecna zależność', () => app.select({ t: 'fl', id: flow.id }), { title: 'Ta zależność na dzisiejszej mapie' }) : null),
    more(
      h('p', null, dependencySentence(d, name)),
      h('p', { class: 'small' }, 'Z ', aLink(app, d.fromAreaId), ' do ', aLink(app, d.toAreaId), ` · ${change}`),
      d.examples.length ? group(`Przykładowe importy (${d.examples.length})`, h('ul', { class: 'links mono small' }, ...d.examples.map((e) => h('li', null, `${e.from} → ${e.to}`)))) : null,
      existing ? h('p', { class: 'small' }, 'Na dzisiejszej mapie: ', link(flowTitle(app, flow), () => app.select({ t: 'fl', id: flow.id }))) : null),
  ];
  app.panel.show('Zależność w PR', `${name(d.fromAreaId)} → ${name(d.toAreaId)}`, ...content);
  return true;
}
