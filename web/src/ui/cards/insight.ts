// Owner's view cards: the reasons block of a ranked estate (level, score, the six parts as bars, reasons, raw values,
// smells, flagged flows, PRs, "Zleć refaktor"), the read-only decision card and the construction-site card.
import type { App } from '../../app/app';
import type { AreaInsight } from '../../types';
import { h, num, plural, toast } from '../dom';
import { chip, facts, link, section } from '../panel';
import { ageLabel, dec1, LEVEL_LABEL, partBars, rankOf, SITE_STATUS } from '../../logic/insights';
import { aLink, bLink } from './common';
import { flowTitle } from './flow';
import { FLAG_LABEL, FLOW_COL, flowTone } from '../../logic/flows';
import { toCss } from '../../logic/lens';
import { icon } from '../icons';
import { levelBadge, usdShort } from '../where';

const LEVEL_CAP: Record<string, string> = { critical: 'Krytyczne', bad: 'Złe', watch: 'Do obserwacji', ok: 'W porządku' };

export async function openTurn(app: App, prId: string): Promise<void> {
  try { await app.turnCtl.open(prId); } catch (e) { toast('Nie udało się otworzyć tury: ' + ((e as Error).message ?? e), 'error'); }
}

function prLink(app: App, prId: string, number: number | null, title?: string): HTMLElement {
  return link(`${number !== null ? '#' + number : prId}${title ? ' ' + title : ''}`, () => void openTurn(app, prId), 'Otwórz turę tego PR-a');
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

/** Reasons block on top of a ranked estate's card. */
export function estateInsight(app: App, ai: AreaInsight): HTMLElement[] {
  const world = app.world!, ins = app.insights.data!;
  const rank = rankOf(ins, ai.areaId);
  const r = ai.raw;
  const smells = world.smells.filter((s) => ai.smellIds.includes(s.id)).sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'bad' ? -1 : 1));
  const flows = world.flows.filter((f) => ai.flowIds.includes(f.id));
  const prs = ai.prIds.slice(0, 8);
  const titles = new Map((app.insights.prs ?? []).map((p) => [p.id, p]));
  const head = h('div', { class: 'ins-head lvl-' + ai.level },
    levelBadge(ai.level, rank),
    h('div', { class: 'ins-lvl' }, h('b', null, LEVEL_CAP[ai.level]), rank ? h('span', { class: 'muted' }, ` · ${rank}. w rankingu`) : null),
    h('div', { class: 'ins-score', title: 'wynik 0–100 z sześciu części' }, h('b', null, String(ai.score)), h('span', { class: 'muted' }, '/100')));
  const action = h('div', { class: 'row-btns' },
    h('button', { class: 'btn primary', type: 'button', onclick: () => app.orderRefactor(ai.areaId) }, h('span', { class: 'ico-wrap', html: icon('fix') }), 'Zleć refaktor'),
    h('span', { class: 'muted small' }, 'jedno zlecenie na całe osiedle, do skopiowania'));
  const rawRows: [string, string][] = [
    ['Linie', num(r.nloc)],
    ['Zmienione linie', `${num(r.changedLines)} (${Math.round(r.relChurn * 100)}% osiedla)`],
    ['Funkcje CC > 10', `${num(r.overCc)}${r.bigFiles ? ` · ${r.bigFiles} ${plural(r.bigFiles, 'duży plik', 'duże pliki', 'dużych plików')}` : ''}`],
    ['Splątania', `${r.tangles} · przepływy z flagą: ${r.flaggedFlows}`],
    ['Uwagi recenzji', `${dec1(r.findingsConfirmed)} potwierdzonych${r.findingsOpen ? ` · ${dec1(r.findingsOpen)} otwartych` : ''}`],
  ];
  if (ins.hasFriday) {
    rawRows.push(['PR-y w oknie', dec1(r.prs)], ['Poprawki agentów', `${dec1(r.fixups)}${r.failedWork ? ` · nieudane: ${dec1(r.failedWork)}` : ''}${r.revertedFiles ? ` · oddane pliki: ${dec1(r.revertedFiles)}` : ''}`],
      ['Koszt', usdShort(r.costUsd)], ['Decyzje', `Twoje ${dec1(r.ownerDecisions)} · auto ${dec1(r.autoDecisions)}`]);
    if (r.reworkPerPr !== undefined) rawRows.push(['Poprawki na PR', dec1(r.reworkPerPr)]);
    if (r.questionsPerPr !== undefined) rawRows.push(['Pytania na PR', dec1(r.questionsPerPr)]);
  }
  if (r.findingsPerKloc !== undefined) rawRows.push(['Uwagi na 1000 linii', dec1(r.findingsPerKloc)]);
  const out: HTMLElement[] = [
    head,
    ai.reasons.length ? h('ul', { class: 'why reasons' }, ...ai.reasons.map((x) => h('li', null, x))) : h('p', { class: 'muted' }, 'Brak wyraźnych powodów w oknie.'),
    action,
    section(`Z czego wynik (${ins.days} dni)`, partsChart(ai), ins.hasFriday ? null : h('p', { class: 'muted small' }, 'Bez danych frameworku uwagi, poprawki i Twoje decyzje liczą się jako zero.')),
    section('Wartości', facts(rawRows)),
  ];
  if (smells.length) out.push(section(`Zapachy kodu (${smells.length})`, h('ul', { class: 'links' }, ...smells.slice(0, 15).map((s) => h('li', null,
    link(s.title, () => app.select({ t: 'sm', id: s.id }), s.detail || s.title, 'sev-' + s.severity))),
  smells.length > 15 ? h('li', { class: 'muted' }, `i ${smells.length - 15} więcej`) : null)));
  if (flows.length) out.push(section(`Podejrzane przepływy (${flows.length})`, h('ul', { class: 'links' }, ...flows.map((f) => h('li', null,
    h('span', { class: 'sw', style: `background:${toCss(FLOW_COL[flowTone(f.flags)])}` }),
    link(flowTitle(app, f), () => app.select({ t: 'fl', id: f.id })),
    h('span', { class: 'muted' }, ' · ' + f.flags.map((x) => FLAG_LABEL[x]).join(', ')))))));
  if (prs.length) out.push(section(`PR-y, które tu budowały (${ai.prIds.length})`, h('ul', { class: 'links' }, ...prs.map((id) => {
    const p = titles.get(id), site = app.insights.sites.get(id);
    return h('li', null, prLink(app, id, p?.number ?? site?.number ?? null, p?.title ?? site?.title),
      site ? h('span', { class: 'muted' }, ' · ' + SITE_STATUS[site.status].label) : null);
  }))));
  return out;
}

/** Small line on a building's card naming the ranked estate it belongs to. */
export function estateChip(app: App, bid: string): HTMLElement | null {
  const ai = app.insights.estateOfBuilding(bid);
  if (!ai || ai.level === 'ok') return null;
  const rank = rankOf(app.insights.data, ai.areaId);
  const a = app.idx!.area(ai.areaId);
  return h('p', { class: 'ins-line lvl-' + ai.level }, levelBadge(ai.level, rank), ' ',
    link(`${a?.name ?? ai.areaId}: ${LEVEL_LABEL[ai.level]}, wynik ${ai.score}`, () => app.select({ t: 'a', id: ai.areaId }), 'Karta osiedla z powodami'));
}

export function decisionCard(app: App, id: string): boolean {
  const d = app.insights.decisions.get(id);
  if (!d) return false;
  const site = d.prId ? app.insights.sites.get(d.prId) : undefined;
  const content: (Node | null)[] = [
    h('div', { class: 'chips' }, chip(d.kind, 'decision-chip'), chip(`czeka ${ageLabel(d.ageHours)}`)),
    d.question.length > 70 ? h('p', { class: 'dec-q' }, d.question) : null,
    d.summary ? h('p', null, d.summary) : null,
    d.options.length ? section('Możliwości', h('div', { class: 'opt-chips' }, ...d.options.map((o) => {
      const rec = d.recommendation !== null && (o.key === d.recommendation || o.label === d.recommendation);
      return h('span', { class: 'opt-chip' + (rec ? ' rec' : ''), title: rec ? 'rekomendacja agenta' : undefined }, rec ? h('span', { class: 'ico-wrap', html: icon('accept') }) : null, o.label, rec ? h('span', { class: 'rec-l' }, 'rekomendowane') : null);
    })), d.recommendation && !d.options.some((o) => o.key === d.recommendation || o.label === d.recommendation)
      ? h('p', { class: 'small' }, h('b', null, 'Rekomendacja: '), d.recommendation) : null) : null,
    facts([
      ['PR', d.prId ? prLink(app, d.prId, d.prNumber, site?.title) : 'bez PR-a'],
      ['Miejsce', d.areaIds.length ? h('span', null, ...d.areaIds.flatMap((a, i) => [i ? ', ' : '', aLink(app, a)]))
        : d.cityIds.length ? d.cityIds.map((c) => app.idx!.cities.get(c)?.name ?? c).join(', ') : 'bez miejsca na mapie'],
      ['Zgłoszone', d.createdAt ? new Date(d.createdAt).toLocaleString('pl-PL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : null],
    ]),
    d.buildingIds.length ? section(`Budynki (${d.buildingIds.length})`, h('ul', { class: 'links' }, ...d.buildingIds.slice(0, 12).map((b) => h('li', null, bLink(app, b))))) : null,
    d.prId ? h('div', { class: 'row-btns' }, h('button', { class: 'btn primary', type: 'button', onclick: () => void openTurn(app, d.prId!) }, 'Otwórz turę PR-a')) : null,
    h('p', { class: 'note' }, h('span', { class: 'ico-wrap', html: icon('ask') }), 'Odpowiadasz we frameworku. Code City niczego tam nie wysyła.'),
  ];
  app.panel.show('Czeka na Ciebie', d.question.length > 70 ? d.question.slice(0, 68) + '…' : d.question, ...content);
  return true;
}

export function siteCard(app: App, prId: string): boolean {
  const st = app.insights.sites.get(prId);
  if (!st) return false;
  const info = SITE_STATUS[st.status];
  const decs = st.decisionIds.map((id) => app.insights.decisions.get(id)).filter((d): d is NonNullable<typeof d> => !!d);
  const content: (Node | null)[] = [
    h('div', { class: 'site-status', style: `--st:${info.color}` }, h('span', { class: 'wh-ico site', style: `--st:${info.color}`, html: icon(info.icon) }),
      h('div', null, h('b', null, info.label[0].toUpperCase() + info.label.slice(1)), h('p', { class: 'muted small' }, info.why))),
    facts([
      ['Pliki', `${num(st.files)}${st.newFiles ? ` · nowe: ${num(st.newFiles)}` : ''}`],
      ['Koszt', usdShort(st.costUsd)], ['Poprawki', dec1(st.fixups)], ['CI', st.ciState ?? '–'],
      ['Szkic', st.draft ? 'tak' : null],
      ['Osiedla', st.areaIds.length ? h('span', null, ...st.areaIds.flatMap((a, i) => [i ? ', ' : '', aLink(app, a)])) : null],
    ]),
    decs.length ? section('Czeka na Ciebie', h('ul', { class: 'links' }, ...decs.map((d) => h('li', null, link(d.question, () => app.select({ t: 'dec', id: d.id })))))) : null,
    h('div', { class: 'row-btns' }, h('button', { class: 'btn primary', type: 'button', onclick: () => void openTurn(app, st.prId) }, 'Otwórz turę PR-a'),
      h('span', { class: 'muted small' }, 'odtwórz budowę i przejrzyj uwagi')),
    st.buildingIds.length ? section(`Budynki z rusztowaniem (${st.buildingIds.length})`, h('ul', { class: 'links' }, ...st.buildingIds.slice(0, 15).map((b) => h('li', null, bLink(app, b))),
      st.buildingIds.length > 15 ? h('li', { class: 'muted' }, `i ${st.buildingIds.length - 15} więcej`) : null)) : null,
  ];
  app.panel.show('Plac budowy', `${st.number !== null ? '#' + st.number + ' ' : ''}${st.title}`, ...content);
  return true;
}
