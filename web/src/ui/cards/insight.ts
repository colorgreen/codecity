// Owner's view cards: the reasons block of a ranked estate (level, score, the six parts as bars, reasons, raw values,
// smells, flagged flows, PRs, "Zleć refaktor"), the decision card and the construction-site card.
import type { App } from '../../app/app';
import type { AreaInsight, OwnerDecision, Site } from '../../types';
import { h, num, plural, toast } from '../dom';
import { chip, facts, link, section } from '../panel';
import { ageLabel, dec1, partBars, rankOf, SITE_STATUS } from '../../logic/insights';
import { aLink, bLink } from './common';
import { flowTitle } from './flow';
import { FLAG_LABEL, FLOW_COL, flowTone } from '../../logic/flows';
import { toCss } from '../../logic/lens';
import { icon } from '../icons';
import { levelBadge, usdShort } from '../where';
import { actions, allList, group, more, reasons, topList } from './brief';

const LEVEL_CAP: Record<string, string> = { critical: 'Krytyczne', bad: 'Złe', watch: 'Do obserwacji', ok: 'W porządku' };

export async function openTurn(app: App, prId: string): Promise<void> {
  try { await app.turnCtl.open(prId); } catch (e) { toast('Nie udało się otworzyć przeglądu PR-a: ' + ((e as Error).message ?? e), 'error'); }
}

function prLink(app: App, prId: string, number: number | null, title?: string): HTMLElement {
  return link(`${number !== null ? '#' + number : prId}${title ? ' ' + title : ''}`, () => void openTurn(app, prId), 'Otwórz przegląd tego PR-a');
}

/** "Otwórz nieudany job": the failed CI job on the forge (or the PR's checks page), in a new tab; null while CI is not
 *  red or the server knows no link. `small`: a quiet text link for lists, else a button-like link. */
export function ciJobLink(st: Site | undefined, small = false): HTMLElement | null {
  if (!st?.ciUrl) return null;
  return h('a', { class: small ? 'ci-job small' : 'btn ci-job', href: st.ciUrl, target: '_blank', rel: 'noreferrer',
    title: 'Nieudany job CI na forge, w nowej karcie' }, 'Otwórz nieudany job');
}

/** The six parts as labelled horizontal bars; the strongest part is drawn in the level colour. */
export function partsChart(ai: AreaInsight): HTMLElement {
  const bars = partBars(ai.parts);
  const top = Math.max(...bars.map((b) => b.points));
  return h('ul', { class: 'parts', 'aria-label': 'Z czego wynika wynik' }, ...bars.map((b) => h('li', { title: `${b.label}: ${b.hint}. Percentyl ${Math.round(b.value * 100)}, waga ${Math.round(b.weight * 100)}%.` },
    h('span', { class: 'pt-l' }, b.label),
    h('span', { class: 'pt-bar' }, h('span', { class: 'pt-fill' + (b.points === top && top > 0 ? ' top lvl-' + ai.level : ''), style: `width:${(b.value * 100).toFixed(0)}%` })),
    h('span', { class: 'pt-v' }, b.points ? '+' + b.points : '0'))));
}

/** A ranked estate's card parts: the verdict (level, rank, score), up to three reasons, "Zleć refaktor", and the details for "Więcej". */
export function estateInsight(app: App, ai: AreaInsight): { head: HTMLElement; why: HTMLElement | null; action: HTMLElement; more: (HTMLElement | null)[] } {
  const world = app.world!, ins = app.insights.data!;
  const rank = rankOf(ins, ai.areaId);
  const r = ai.raw;
  const smells = world.smells.filter((s) => ai.smellIds.includes(s.id)).sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'bad' ? -1 : 1));
  const flows = world.flows.filter((f) => ai.flowIds.includes(f.id));
  const titles = new Map((app.insights.prs ?? []).map((p) => [p.id, p]));
  const head = h('div', { class: 'ins-head lvl-' + ai.level },
    levelBadge(ai.level, rank),
    h('div', { class: 'ins-lvl' }, h('b', null, LEVEL_CAP[ai.level]), rank ? h('span', { class: 'muted' }, ` · ${rank}. w rankingu`) : null),
    h('div', { class: 'ins-score', title: 'wynik 0–100 z sześciu części' }, h('b', null, String(ai.score)), h('span', { class: 'muted' }, '/100')));
  const action = h('button', { class: 'btn primary', type: 'button', title: 'Jedno zlecenie na całe osiedle, do skopiowania', onclick: () => app.orderRefactor(ai.areaId) },
    h('span', { class: 'ico-wrap', html: icon('fix') }), 'Zleć refaktor');
  const rawRows: [string, string][] = [
    ['Linie', num(r.nloc)],
    ['Zmienione linie', `${num(r.changedLines)} (${Math.round(r.relChurn * 100)}% osiedla)`],
    ['Funkcje CC > 10', `${num(r.overCc)}${r.bigFiles ? ` · ${r.bigFiles} ${plural(r.bigFiles, 'duży plik', 'duże pliki', 'dużych plików')}` : ''}`],
    ['Splątania', `${r.tangles} · zależności z flagą: ${r.flaggedFlows}`],
    ['Uwagi recenzji', `${dec1(r.findingsConfirmed)} potwierdzonych${r.findingsOpen ? ` · ${dec1(r.findingsOpen)} otwartych` : ''}`],
  ];
  if (ins.hasFriday) {
    rawRows.push(['PR-y w oknie', dec1(r.prs)], ['Poprawki agentów', `${dec1(r.fixups)}${r.failedWork ? ` · nieudane: ${dec1(r.failedWork)}` : ''}${r.revertedFiles ? ` · oddane pliki: ${dec1(r.revertedFiles)}` : ''}`],
      ['Koszt', usdShort(r.costUsd)], ['Decyzje', `Twoje ${dec1(r.ownerDecisions)} · auto ${dec1(r.autoDecisions)}`]);
    if (r.reworkPerPr !== undefined) rawRows.push(['Poprawki na PR', dec1(r.reworkPerPr)]);
    if (r.questionsPerPr !== undefined) rawRows.push(['Pytania na PR', dec1(r.questionsPerPr)]);
  }
  if (r.findingsPerKloc !== undefined) rawRows.push(['Uwagi na 1000 linii', dec1(r.findingsPerKloc)]);
  const smellRow = (s: (typeof smells)[number]) => link(s.title, () => app.select({ t: 'sm', id: s.id }), s.detail || s.title, 'sev-' + s.severity);
  const flowRow = (f: (typeof flows)[number]) => h('span', null, h('span', { class: 'sw', style: `background:${toCss(FLOW_COL[flowTone(f.flags)])}` }),
    link(flowTitle(app, f), () => app.select({ t: 'fl', id: f.id })), h('span', { class: 'muted' }, ' · ' + f.flags.map((x) => FLAG_LABEL[x]).join(', ')));
  // PRs newest first as the server orders them
  const prRow = (id: string) => {
    const p = titles.get(id), site = app.insights.sites.get(id);
    return h('span', null, prLink(app, id, p?.number ?? site?.number ?? null, p?.title ?? site?.title), site ? h('span', { class: 'muted' }, ' · ' + SITE_STATUS[site.status].label) : null, site?.ciUrl ? ' · ' : null, ciJobLink(site, true));
  };
  return {
    head,
    why: ai.reasons.length ? h('ul', { class: 'reasons' }, ...ai.reasons.slice(0, 3).map((x) => h('li', null, x))) : h('p', { class: 'muted' }, 'Brak wyraźnych powodów w oknie.'),
    action,
    more: [
      section(`Z czego wynik (${ins.days} dni)`, partsChart(ai), ins.hasFriday ? null : h('p', { class: 'muted small' }, 'Bez danych frameworku uwagi, poprawki i Twoje decyzje liczą się jako zero.')),
      ai.reasons.length > 3 ? h('ul', { class: 'why' }, ...ai.reasons.slice(3).map((x) => h('li', null, x))) : null,
      section('Wartości', facts(rawRows)),
      smells.length ? section(`Zapachy kodu (${smells.length})`, topList('Zapachy', smells, smellRow, { which: 'najpoważniejsze' }), allList('Zapachy', smells, smellRow)) : null,
      flows.length ? section(`Podejrzane zależności (${flows.length})`, topList('Zależności', flows, flowRow), allList('Zależności', flows, flowRow)) : null,
      ai.prIds.length ? section(`PR-y, które tu budowały (${ai.prIds.length})`, topList('PR-y', ai.prIds, prRow, { which: 'najnowsze' }), allList('PR-y', ai.prIds, prRow)) : null,
    ],
  };
}

const ANSWER_NOTE = 'Tryb prod: kliknięta odpowiedź trafi do Friday po potwierdzeniu.';

/** The options of a decision: in prod mode each is an answer Friday carries out (after a confirmation, app/prod.ts). */
function decisionOptions(app: App, d: OwnerDecision): HTMLElement | null {
  return d.options.length ? h('div', { class: 'opt-chips' }, ...d.options.map((o) => {
    const rec = d.recommendation !== null && (o.key === d.recommendation || o.label === d.recommendation);
    const inner = [rec ? h('span', { class: 'ico-wrap', html: icon('accept') }) : null, o.label, rec ? h('span', { class: 'rec-l' }, 'rekomendowane') : null];
    const taken = app.prod.answering?.id === d.id && app.prod.answering.key === o.key;
    if (app.prod.on) return h('button', { class: 'opt-chip prod-act' + (rec ? ' rec' : '') + (taken ? ' taken' : ''), type: 'button', disabled: app.prod.busy, 'aria-busy': String(taken),
      title: 'Odpowiedz tak w Friday (po potwierdzeniu)', onclick: () => void app.prod.answerDecision(d, o.key) }, ...inner);
    return h('span', { class: 'opt-chip' + (rec ? ' rec' : ''), title: rec ? 'rekomendacja agenta' : undefined }, ...inner);
  })) : null;
}

/** With prod mode off: the switch right where the answer is wanted (disabled with its reason when the configuration has none). */
function prodSwitch(app: App): HTMLElement | null {
  if (app.prod.on) return null;
  const a = app.prod.available;
  return actions(h('button', { class: 'btn', type: 'button', disabled: !a.enabled, title: a.tip, onclick: () => void app.prod.toggle(true) }, 'Włącz tryb prod, żeby odpowiedzieć'));
}

/** The PR card's block "Friday czeka na Twoją decyzję": the open decisions about the PR itself, answered in place. */
export function prDecisionBlock(app: App, list: OwnerDecision[]): HTMLElement | null {
  if (!list.length) return null;
  return h('section', { class: 'rv-sec rv-dec' }, h('h3', null, 'Friday czeka na Twoją decyzję'),
    ...list.map((d) => h('div', { class: 'rv-dec-row' }, h('p', null, link(d.question, () => app.select({ t: 'dec', id: d.id }), 'Karta decyzji')), decisionOptions(app, d))),
    app.prod.on ? h('p', { class: 'muted small' }, ANSWER_NOTE) : null, prodSwitch(app));
}

export function decisionCard(app: App, id: string): boolean {
  const d = app.insights.decisions.get(id);
  if (!d) return false;
  const site = d.prId ? app.insights.sites.get(d.prId) : undefined;
  const bRow = (b: string) => bLink(app, b);
  const where = d.areaIds.length ? h('span', null, ...d.areaIds.slice(0, 3).flatMap((a, i) => [i ? ', ' : '', aLink(app, a)]), d.areaIds.length > 3 ? ` i ${d.areaIds.length - 3} innych` : '')
    : d.cityIds.length ? d.cityIds.map((c) => app.idx!.cities.get(c)?.name ?? c).join(', ') : null;
  const content: (Node | null)[] = [
    h('div', { class: 'chips' }, chip(d.kind, 'decision-chip'), chip(`czeka ${ageLabel(d.ageHours)}`, (d.ageHours ?? 0) >= 48 ? 'warn' : '')),
    d.question.length > 70 ? h('p', { class: 'dec-q' }, d.question) : null,
    d.summary ? h('p', null, d.summary) : null,
    decisionOptions(app, d),
    d.recommendation && !d.options.some((o) => o.key === d.recommendation || o.label === d.recommendation)
      ? h('p', { class: 'small' }, h('b', null, 'Rekomendacja: '), d.recommendation) : null,
    where ? h('p', { class: 'small' }, 'Dotyczy: ', where) : null,
    actions(d.prId ? h('button', { class: 'btn primary', type: 'button', onclick: () => void openTurn(app, d.prId!) }, 'Otwórz przegląd PR-a') : null),
    h('p', { class: 'muted small' }, app.prod.on ? ANSWER_NOTE : 'Tryb prod wyłączony: odpowiedzieć możesz w Friday albo tutaj, po jego włączeniu.'),
    prodSwitch(app),
    more(
      facts([
        ['PR', d.prId ? prLink(app, d.prId, d.prNumber, site?.title) : 'bez PR-a'],
        ['CI', site?.ciUrl ? h('span', null, 'nie przechodzi · ', ciJobLink(site, true)) : null],
        ['Zgłoszone', d.createdAt ? new Date(d.createdAt).toLocaleString('pl-PL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : null],
      ]),
      d.buildingIds.length ? group(`Budynki (${d.buildingIds.length})`, topList('Budynki', d.buildingIds, bRow), allList('Budynki', d.buildingIds, bRow)) : null),
  ];
  app.panel.show('Czeka na Ciebie', d.question.length > 70 ? d.question.slice(0, 68) + '…' : d.question, ...content);
  return true;
}

export function siteCard(app: App, prId: string): boolean {
  const st = app.insights.sites.get(prId);
  if (!st) return false;
  const info = SITE_STATUS[st.status];
  const decs = st.decisionIds.map((id) => app.insights.decisions.get(id)).filter((d): d is NonNullable<typeof d> => !!d);
  const bRow = (b: string) => bLink(app, b);
  const dRow = (d: (typeof decs)[number]) => link(d.question, () => app.select({ t: 'dec', id: d.id }));
  const content: (Node | null)[] = [
    h('div', { class: 'site-status', style: `--st:${info.color}` }, h('span', { class: 'wh-ico site', style: `--st:${info.color}`, html: icon(info.icon) }),
      h('div', null, h('b', null, info.label[0].toUpperCase() + info.label.slice(1)), h('p', { class: 'muted small' }, info.why))),
    reasons([
      `${num(st.files)} ${plural(st.files, 'plik', 'pliki', 'plików')}${st.newFiles ? `, nowe: ${num(st.newFiles)}` : ''} · koszt ${usdShort(st.costUsd)}${st.fixups ? ` · poprawki: ${dec1(st.fixups)}` : ''}`,
      st.ciState && st.ciState !== 'success' ? `CI: ${st.ciState}` : null,
    ]),
    decs.length ? topList('Czeka na Ciebie', decs, dRow, { which: 'pierwsze' }) : null,
    actions(h('button', { class: 'btn primary', type: 'button', title: 'Zmienione budynki i uwagi do decyzji', onclick: () => void openTurn(app, st.prId) }, 'Otwórz przegląd PR-a'),
      ciJobLink(st)),
    more(
      facts([['CI', st.ciState ?? '–'], ['Szkic', st.draft ? 'tak' : null],
        ['Osiedla', st.areaIds.length ? h('span', null, ...st.areaIds.flatMap((a, i) => [i ? ', ' : '', aLink(app, a)])) : null]]),
      allList('Czeka na Ciebie', decs, dRow),
      st.buildingIds.length ? group(`Budynki z rusztowaniem (${st.buildingIds.length})`, topList('Budynki', st.buildingIds, bRow), allList('Budynki', st.buildingIds, bRow)) : null),
  ];
  app.panel.show('Plac budowy', `${st.number !== null ? '#' + st.number + ' ' : ''}${st.title}`, ...content);
  return true;
}
