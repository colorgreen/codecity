// The review of a pull request (docs/contract.md, "Pull requests: the review"): the context bar's content and the one
// card. The card: the status line (CI, the review's verdict, conflicts), a verdict, the plan's changes and warnings,
// the table "Uwagi" with a decision per row ("Popraw", "Odłóż", "Przyjmij"), one primary button that says what will
// happen, and after sending the outcome in one line. Everything else (the changes, how the agent worked, the replay's
// steps) is folded in "Więcej". Also the card of a group of bubbles.
import type { App } from '../../app/app';
import type { BarContent } from '../../app/nav';
import type { Action, Change, TurnEvent } from '../../types';
import { h, plural } from '../dom';
import { link } from '../panel';
import { icon } from '../icons';
import { changeDot, changeRow } from './common';
import { group, more, topList, verdict } from './brief';
import { changeSize, sevScore } from '../../logic/brief';
import { agentBlock } from './agent';
import { prDecisionBlock } from './insight';
import { prDecisions } from '../../logic/prod';
import { planBlock } from './planBlock';
import { boundsBlock } from './bounds';
import { isSmell, splitEvents } from '../../logic/turnRules';
import { CHANGE_STYLE, SHOWN, changeCounts } from '../../logic/changes';
import { DECISION_LABEL, DECISION_WHY, fixLimitReached, fixLimitText, outcomeLine, primaryAction, prodNote, stageOf, statusFacts, undecided } from '../../logic/review';

/** The four change colours as dots with their counts only (zero counts left out). */
function compactCounts(changes: Change[]): HTMLElement {
  const n = changeCounts(changes);
  return h('ul', { class: 'ch-legend cb-ch', 'aria-label': 'Zmiany w kolorach' }, ...SHOWN.filter((s) => n[s]).map((s) =>
    h('li', { title: `${CHANGE_STYLE[s].plural}: ${n[s]}` }, changeDot(s), h('b', null, String(n[s])))));
}

/** The context bar of a review: the PR in plain words, "Przed | Po" of a refactor proposal, the optional replay. */
export function prBar(app: App): BarContent {
  const tc = app.turnCtl, t = tc.turn;
  if (!t) return { label: 'PR', text: 'Wczytuję…' };
  const po = tc.view === 'po';
  const label = t.pr.number !== null ? `PR #${t.pr.number}` : t.after ? 'Propozycja' : 'PR hipotetyczny';
  const viewSwitch = t.after ? h('div', { class: 'mode-switch cb-view', role: 'group', 'aria-label': 'Przed albo po zmianie (P)' },
    ...(['przed', 'po'] as const).map((v) => h('button', { class: 'seg-btn' + (tc.view === v ? ' on' : ''), type: 'button', 'data-k': 'view-' + v,
      onclick: () => void tc.setView(v), 'aria-pressed': String(tc.view === v), disabled: tc.viewLoading,
      title: v === 'po' ? 'Miasto po tej propozycji (P)' : 'Dzisiejsze miasto ze zmianami propozycji (P)' }, v === 'po' ? 'Po' : 'Przed'))) : null;
  const all = t.steps.flatMap((s) => s.changes);
  const upto = tc.whole ? all : t.steps.filter((s) => s.index <= tc.step).flatMap((s) => s.changes);
  // the replay is optional: one small control; while it runs, where it stands and the way back to every change
  const canReplay = !po && t.steps.length > 1;
  const replay = !canReplay ? null : !tc.replaying
    ? h('button', { class: 'btn small cb-replay', type: 'button', 'data-k': 'replay', title: 'Pokaż budowę krok po kroku, od fundamentów (Spacja)', onclick: () => tc.toggleAuto() },
      h('span', { class: 'ico-wrap', html: icon('play') }), 'Odtwórz budowę')
    : h('span', { class: 'cb-replaying' },
      h('span', { class: 'cb-step', title: t.steps[tc.step]?.title ?? '' }, `Krok ${tc.step + 1}/${t.steps.length}`),
      h('button', { class: 'btn small', type: 'button', 'data-k': 'replay', 'aria-label': tc.autoPlaying ? 'Pauza' : 'Odtwarzaj dalej', title: tc.autoPlaying ? 'Pauza (Spacja)' : 'Odtwarzaj dalej (Spacja)',
        onclick: () => tc.toggleAuto(), html: icon(tc.autoPlaying ? 'pause' : 'play') }),
      h('button', { class: 'btn small', type: 'button', 'data-k': 'whole', title: 'Wszystkie zmiany PR-a naraz (C)', onclick: () => tc.showWhole() }, 'Wszystkie zmiany'));
  return { label, text: t.pr.title, controls: [viewSwitch, compactCounts(upto), replay] };
}

/** One row of the table "Uwagi": the finding (opens its card) and its decision as three buttons. */
function findingRow(app: App, e: TurnEvent, editable: boolean): HTMLElement {
  const tc = app.turnCtl, t = tc.turn!, d = t.decisions[e.id];
  const refuted = e.verdict === 'refuted';
  const btn = (a: Action) => {
    const limit = a === 'fix' && fixLimitReached(t, e.id);
    return h('button', { class: `rv-d d-${a}${d === a ? ' on' : ''}`, type: 'button', 'aria-pressed': String(d === a),
      disabled: !editable || tc.busy || limit, title: limit ? fixLimitText(t.budget.crews) : `${DECISION_LABEL[a]}: ${DECISION_WHY[a]}${d === a ? ' (kliknij ponownie, żeby cofnąć)' : ''}`,
      onclick: () => void tc.decide(e.id, d === a ? null : a) }, DECISION_LABEL[a]);
  };
  const sel = app.sel?.t === 'ev' && app.sel.id === e.id;
  return h('tr', { class: `rv-row sev-${e.severity}${d ? ' decided' : ''}${refuted ? ' refuted' : ''}${sel ? ' on' : ''}` },
    h('td', { class: 'rv-what' }, h('button', { class: 'rv-f', type: 'button', title: (e.detail || e.title) + ' · pokaż na mapie', onclick: () => app.select({ t: 'ev', id: e.id }) },
      h('span', { class: 'rv-ico', html: icon(e.kind) }), h('span', { class: 'rv-t' }, e.title),
      refuted ? h('span', { class: 'chip rv-ref', title: 'Sprawdzenie obaliło tę uwagę: decyzja nie jest wymagana' }, 'obalona') : null)),
    h('td', { class: 'rv-act' }, h('div', { class: 'rv-seg', role: 'group', 'aria-label': 'Decyzja: ' + e.title }, btn('fix'), btn('defer'), btn('accept'))));
}

/** The card of the review (no selection). */
export function prCard(app: App): void {
  const tc = app.turnCtl, t = tc.turn!;
  const po = tc.view === 'po';
  const stage = stageOf(t.phase);
  const editable = stage === 'open';
  // what Friday raised (and a scenario's events); the code smells of the changed buildings only with "Jakość kodu",
  // apart from them, never waiting for a decision
  const { findings: events } = splitEvents(t.events);
  const findings = events.filter((e) => !isSmell(e));
  const smells = app.layers.quality ? events.filter(isSmell) : [];
  const site = app.insights.sites.get(t.pr.id) ?? null;
  // the status line: what the data says about CI, the review and merging, as coloured chips
  const facts = statusFacts(t.pr, t.review, site);
  const status = facts.length ? h('div', { class: 'rv-status' }, ...facts.map((f) => h('span', { class: 'chip rv-st t-' + f.tone }, f.text))) : null;
  // the verdict: how many findings wait for the owner
  const open = undecided(t);
  const worst = findings.filter((e) => e.verdict !== 'refuted' && !t.decisions[e.id]).sort((a, b) => sevScore(b) - sevScore(a))[0];
  // what Friday asks about the PR itself (the merge): answered here, not among the findings
  const asked = prDecisions(app.insights.decisions.values(), t.pr.id);
  const verdictLine = !findings.length ? verdict(asked.length ? 'Recenzja bez uwag. Friday czeka na Twoją decyzję.' : 'Recenzja bez uwag. Nic do zdecydowania.', asked.length ? 'warn' : 'ok')
    : open ? verdict(`${open} ${plural(open, 'uwaga czeka', 'uwagi czekają', 'uwag czeka')} na Twoją decyzję`, worst?.severity === 'bad' ? 'bad' : 'warn')
      : verdict(editable ? 'Każda uwaga ma decyzję' : `${findings.length} ${plural(findings.length, 'uwaga', 'uwagi', 'uwag')} z decyzją`, 'ok');
  // what the PR changes in the plan (at most three warnings) and, for a refactor proposal, its boundaries
  const plan = t.after && !po ? { head: null, more: null } : planBlock(app, t);
  const bounds = boundsBlock(app, t);
  const review = t.review?.summary ? h('p', { class: 'muted small clamp3 rv-sum', title: 'Kliknij, aby rozwinąć', onclick: (e: Event) => (e.currentTarget as HTMLElement).classList.toggle('open') }, 'Recenzja: ' + t.review.summary) : null;
  // the table "Uwagi": undecided first (worst on top), then decided, refuted last
  const rank = (e: TurnEvent) => (e.verdict === 'refuted' ? 2 : t.decisions[e.id] ? 1 : 0);
  const rows = [...findings].sort((a, b) => rank(a) - rank(b) || sevScore(b) - sevScore(a));
  const fixes = Object.values(t.decisions).filter((d) => d === 'fix').length;
  const table = rows.length ? h('section', { class: 'rv-sec' },
    h('h3', null, 'Uwagi', h('span', { class: 'wh-n' }, String(rows.length))),
    h('table', { class: 'rv-table' }, h('tbody', null, ...rows.map((e) => findingRow(app, e, editable)))),
    editable && fixes >= t.budget.crews ? h('p', { class: 'muted small' }, fixLimitText(t.budget.crews)) : null) : null;
  const smellRows = [...smells].sort((a, b) => Number(!!t.decisions[a.id]) - Number(!!t.decisions[b.id]) || sevScore(b) - sevScore(a));
  const smellTable = smellRows.length ? h('details', { class: 'rv-sec rv-smells', 'data-k': 'smells' },
    h('summary', null, `Zapachy kodu w zmienionych plikach (${smellRows.length})`),
    h('p', { class: 'muted small' }, 'Jakość kodu, nie uwagi recenzji: nie wymagają decyzji i nie idą do Friday.'),
    h('table', { class: 'rv-table' }, h('tbody', null, ...smellRows.map((e) => findingRow(app, e, editable))))) : null;
  const decidable = findings.length + smells.length;
  // the one primary button, the reason it waits, where it goes; after sending the outcome in one line
  const finish = app.prod.planFor('result'), accept = app.prod.planFor('accepted');
  const p = primaryAction(t, { prodOn: app.prod.on, finish, accept, busy: tc.busy || app.prod.busy });
  // no finding to decide and nothing for Friday about them: no dead button beside the question that does wait
  const idle = editable && !decidable && !finish?.steps.length && asked.length > 0;
  const primary = p && !idle ? h('button', { class: 'btn primary rv-go' + (p.friday ? ' prod-act' : app.prod.on ? ' local-only' : ''), type: 'button', disabled: !p.enabled,
    onclick: () => void (p.action === 'save' ? tc.save() : tc.approve()) }, p.label) : null;
  const outcome = outcomeLine(t, tc.sentTo, tc.approvedTo);
  const note = prodNote(app.prod.on, stage, finish, accept);
  const foot = idle ? null : h('div', { class: 'rv-foot' },
    outcome ? h('p', { class: 'rv-outcome' }, h('span', { class: 'ico-wrap', html: icon('accept') }), outcome) : null,
    primary || (!editable && decidable) ? h('div', { class: 'rv-btns' }, primary,
      !editable && decidable ? h('button', { class: 'btn', type: 'button', disabled: tc.busy, title: 'Decyzje znowu do zmiany, tak jak były', onclick: () => void tc.reopen() }, 'Zmień decyzje') : null) : null,
    p && p.why && !idle ? h('p', { class: 'rv-why' }, p.why) : null,
    note && !idle && (decidable || app.prod.on) ? h('p', { class: 'muted small rv-note' + (app.prod.on ? ' prod-note' : '') }, note) : null);
  // folded: the changes, how the agent worked, the replay's steps, the rest of the plan and of the boundaries
  const placed = (c: Change) => (po ? !!app.world!.buildings.find((b) => b.path === c.path) : !!(c.buildingId && app.idx!.building(c.buildingId)) || !!c.site);
  const all = t.steps.flatMap((s) => s.changes);
  const off = all.filter((c) => !placed(c));
  const changeLine = (c: Change) => h('span', null, changeDot(c.status), ' ', link(c.path.slice(c.path.lastIndexOf('/') + 1), () => app.changeCtl.select(c.path), 'Co robi ta zmiana: ' + c.path, 'path'),
    h('span', { class: 'muted small' }, ` +${c.additions ?? 0} −${c.deletions ?? 0}`));
  const folded = more(
    topList('Zmiany', all, changeLine, { score: changeSize, which: 'największe' }),
    agentBlock(app, t),
    plan.more, bounds.more,
    po || t.steps.length < 2 ? null : group('Budowa krok po kroku', h('ol', { class: 'step-list' }, ...t.steps.map((s, k) => h('li', { class: !tc.whole && k === tc.step ? 'on' : '' },
      link(`${s.title} (${s.changes.length})`, () => tc.setStep(k), 'Pokaż ten krok na mapie'))))),
    off.length ? group(`Zmiany bez miejsca na mapie (${off.length})`, h('ul', { class: 'changes' }, ...off.map((c) => changeRow(app, c)))) : null,
    h('p', { class: 'muted small' }, po ? 'Przeniesione budynki stoją na nowych miejscach (żółte), puste działki po nich mają żółty obrys.'
      : 'Zmienione pliki mają kolor zmiany; pliki bez budynku stoją jako półprzezroczyste duchy; reszta miasta jest przygaszona.'));
  app.panel.show(t.after ? (po ? 'Propozycja · po zmianie' : 'Propozycja refaktoru') : 'Przegląd PR-a', t.pr.title,
    status, verdictLine, prDecisionBlock(app, asked), bounds.head, plan.head, review, table, smellTable, foot, folded);
}

export function groupCard(app: App, refs: string[]): boolean {
  const t = app.turnCtl.turn;
  const items = refs.map((r) => {
    const [kind, id] = [r.slice(0, r.indexOf(':')), r.slice(r.indexOf(':') + 1)];
    if (kind === 'event') {
      const e = t?.events.find((x) => x.id === id);
      if (!e) return null;
      const d = t!.decisions[e.id];
      return h('li', { class: `ev-row sev-${e.severity}${d ? ' decided' : ''}` }, h('button', { class: 'ev-btn', type: 'button', onclick: () => app.select({ t: 'ev', id: e.id }) },
        h('span', { class: 'ev-ico', html: icon(e.kind) }), h('span', { class: 'ev-title' }, e.title),
        h('span', { class: 'ev-state' }, d ? DECISION_LABEL[d] : e.verdict === 'refuted' ? 'obalona' : 'bez decyzji')));
    }
    const s = app.world!.smells.find((x) => x.id === id);
    return s ? h('li', { class: 'ev-row sev-' + s.severity }, h('button', { class: 'ev-btn', type: 'button', onclick: () => app.select({ t: 'sm', id: s.id }) },
      h('span', { class: 'ev-ico', html: icon(s.kind) }), h('span', { class: 'ev-title' }, s.title),
      h('span', { class: 'ev-state' }, app.idx!.building(s.buildingIds[0])?.name ?? ''))) : null;
  }).filter((x): x is HTMLLIElement => !!x);
  if (!items.length) return false;
  app.panel.show('Dymki w okolicy', `${items.length} ${plural(items.length, 'uwaga', 'uwagi', 'uwag')}`,
    h('p', { class: 'muted small' }, 'Przybliż kamerę, żeby dymki rozdzieliły się na budynki.'),
    h('ul', { class: 'ev-list' }, ...items));
  return true;
}
