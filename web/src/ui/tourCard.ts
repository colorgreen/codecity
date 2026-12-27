// The stop card of the walk ("Obchód"), docked bottom-centre: step dots, kind, title, reason, the details of the
// subject (estate reasons with compact score bars, the flow and its rule, the decision, the site), the stop's actions
// and the owner's judgement. Also the end screen and the empty walk. Pure rendering: the controller passes callbacks.
import type { App } from '../app/app';
import type { Stop, StopAction } from '../types';
import { h, plural } from './dom';
import { icon } from './icons';
import { SPOT_CHECK_WHY, STOP_KIND_LABEL, hitRate, ratedLine, type TourMachine } from '../logic/tour';
import { dec1, LEVEL_LABEL, partBars, SITE_STATUS } from '../logic/insights';
import { FLAG_LABEL, FLAG_WHY, flowTone } from '../logic/flows';
import { flowTitle } from './cards/flow';
import { levelBadge, usdShort } from './where';

export interface TourCallbacks {
  action(a: StopAction, s: Stop): void;
  judge(j: 'useful' | 'noise' | 'skip'): void;
  back(): void;
  goTo(i: number): void;
  leave(): void;
  undoRule(s: Stop): void;
  /** note typed for a flow rule */
  note: { value: string };
}

const ACTION_LABEL: Record<StopAction, string> = {
  'open-decision': 'Pokaż decyzję', 'open-turn': 'Otwórz turę PR-a', 'order-refactor': 'Zleć refaktor',
  'allow-flow': 'Dopuszczam', 'forbid-flow': 'Zakazuję', look: 'Rozejrzyj się',
};
const ACTION_ICON: Partial<Record<StopAction, string>> = {
  'open-decision': 'ask', 'open-turn': 'site', 'order-refactor': 'fix', 'allow-flow': 'seal', 'forbid-flow': 'barrier', look: 'eye',
};

function dots(m: TourMachine, cb: TourCallbacks): HTMLElement {
  return h('ol', { class: 'tc-dots', 'aria-label': `Przystanek ${m.index + 1} z ${m.stops.length}` }, ...m.stops.map((s, i) => {
    const j = m.log.judged[s.id];
    const cls = 'tc-dot' + (i === m.index && m.phase !== 'end' ? ' on' : '') + (j ? ' j-' + j : '');
    return h('li', null, h('button', { class: cls, type: 'button', title: `${i + 1}. ${s.title}${j === 'useful' ? ' · przydatne' : j === 'noise' ? ' · szum' : j === 'skip' ? ' · bez oceny' : ''}`,
      'aria-current': i === m.index ? 'step' : undefined, onclick: () => cb.goTo(i) }, j === 'useful' ? '✓' : j === 'noise' ? '×' : ''));
  }));
}

/** What the stop is about, in a few compact lines. */
function detail(app: App, s: Stop, cb: TourCallbacks): HTMLElement | null {
  const ins = app.insights;
  if (s.kind === 'critical-area' || s.kind === 'spot-check') {
    const ai = s.areaId ? ins.byArea.get(s.areaId) : undefined;
    if (!ai) return s.kind === 'spot-check' ? h('p', { class: 'tc-why' }, SPOT_CHECK_WHY) : null;
    const bars = partBars(ai.parts);
    const top = Math.max(...bars.map((b) => b.points));
    return h('div', { class: 'tc-detail tc-estate' },
      s.kind === 'spot-check' ? h('p', { class: 'tc-why' }, h('span', { class: 'ico-wrap', html: icon('eye') }), SPOT_CHECK_WHY) : null,
      h('div', { class: 'tc-est-head' }, levelBadge(ai.level, null), h('b', null, `${LEVEL_LABEL[ai.level]} · wynik ${ai.score}`)),
      h('div', { class: 'tc-est-body' },
        ai.reasons.some((r) => r !== s.reason) ? h('ul', { class: 'tc-reasons' }, ...ai.reasons.filter((r) => r !== s.reason).slice(0, 3).map((r) => h('li', null, r))) : null,
        h('ul', { class: 'tc-parts', 'aria-label': 'Z czego wynika wynik' }, ...bars.map((b) => h('li', { title: `${b.label}: ${b.hint}` },
          h('span', { class: 'pt-l' }, b.label),
          h('span', { class: 'pt-bar' }, h('span', { class: 'pt-fill' + (b.points === top && top > 0 ? ' top lvl-' + ai.level : ''), style: `width:${(b.value * 100).toFixed(0)}%` })),
          h('span', { class: 'pt-v' }, b.points ? '+' + b.points : '0'))))));
  }
  if (s.kind === 'flow') {
    const f = app.world!.flows.find((x) => x.id === s.flowId);
    if (!f) return h('p', { class: 'muted' }, 'Tego przepływu nie ma już na mapie.');
    const back = f.reverse?.imports ?? app.world!.flows.find((x) => x.fromAreaId === f.toAreaId && x.toAreaId === f.fromAreaId)?.imports ?? 0;
    const rule = app.plan.rule(f);
    const tone = flowTone(f.flags);
    return h('div', { class: 'tc-detail tc-flow' },
      h('div', { class: 'chips' }, ...f.flags.map((x) => h('span', { class: 'chip ' + (tone === 'bad' ? 'sev-bad' : 'warn') }, FLAG_LABEL[x])),
        h('span', { class: 'chip' }, `${f.imports} ${plural(f.imports, 'import', 'importy', 'importów')} → · ← ${back}`),
        f.wiring ? h('span', { class: 'chip', title: 'importy pliku startowego (okablowanie) nie liczą się jako splątanie' }, `okablowanie: ${f.wiring}`) : null),
      f.flags[0] ? h('p', { class: 'tc-why' }, FLAG_WHY[f.flags[0]]) : null,
      rule ? h('p', { class: 'tc-rule r-' + rule.verdict },
        h('span', { class: 'ico-wrap', html: icon(rule.verdict === 'allow' ? 'seal' : 'barrier') }),
        h('b', null, rule.verdict === 'allow' ? 'Dopuściłeś ten kierunek' : 'Zakazałeś tego kierunku'), rule.note ? ` · „${rule.note}”` : '',
        ' ', h('button', { class: 'link', type: 'button', onclick: () => cb.undoRule(s), disabled: app.plan.busy }, 'Cofnij decyzję'))
        : app.plan.available ? h('label', { class: 'tc-note' }, h('span', { class: 'sr' }, 'Notatka do decyzji'),
          noteInput(cb)) : null);
  }
  if (s.kind === 'decision') {
    const d = s.decisionId ? ins.decisions.get(s.decisionId) : undefined;
    if (!d) return h('p', { class: 'muted' }, 'Ta decyzja jest już rozstrzygnięta.');
    return h('div', { class: 'tc-detail' },
      d.summary ? h('p', { class: 'tc-sum', title: d.summary }, d.summary) : null,
      d.options.length ? h('div', { class: 'opt-chips' }, ...d.options.map((o) => {
        const rec = d.recommendation !== null && (o.key === d.recommendation || o.label === d.recommendation);
        return h('span', { class: 'opt-chip' + (rec ? ' rec' : ''), title: o.label }, rec ? h('span', { class: 'ico-wrap', html: icon('accept') }) : null, o.label, rec ? h('span', { class: 'rec-l' }, 'rekomendowane') : null);
      })) : null,
      h('p', { class: 'muted small' }, 'Odpowiadasz we frameworku; Code City niczego tam nie wysyła.'));
  }
  if (s.kind === 'site' || s.kind === 'agent-trouble') {
    const st = s.prId ? ins.sites.get(s.prId) : undefined;
    if (!st) return null;
    const info = SITE_STATUS[st.status];
    return h('div', { class: 'tc-detail' }, h('p', { class: 'tc-site', style: `--st:${info.color}` },
      h('span', { class: 'wh-ico site', style: `--st:${info.color}`, html: icon(info.icon) }),
      h('span', null, h('b', null, info.label), ` · ${st.files} plików · ${dec1(st.fixups)} ${plural(Math.round(st.fixups), 'poprawka', 'poprawki', 'poprawek')} · ${usdShort(st.costUsd)}`)));
  }
  return null;
}

function noteInput(cb: TourCallbacks): HTMLInputElement {
  const el = h('input', { class: 'tc-note-in', type: 'text', maxlength: '200', placeholder: 'Notatka do decyzji (opcjonalnie), np. „tylko typy, bez logiki”', value: cb.note.value }) as HTMLInputElement;
  el.addEventListener('input', () => { cb.note.value = el.value; });
  return el;
}

export function stopCard(app: App, m: TourMachine, cb: TourCallbacks): HTMLElement {
  const s = m.current!;
  const kind = s.kind === 'critical-area' && s.areaId ? (app.insights.byArea.get(s.areaId)?.level === 'critical' ? 'Osiedle krytyczne' : 'Złe osiedle') : STOP_KIND_LABEL[s.kind];
  const flow = s.kind === 'flow' ? app.world!.flows.find((x) => x.id === s.flowId) : undefined;
  const ruled = flow ? app.plan.rule(flow) : null;
  const acts = s.actions.filter((a) => !(ruled && (a === 'allow-flow' || a === 'forbid-flow')) && !((a === 'allow-flow' || a === 'forbid-flow') && !app.plan.available));
  const title = flow ? flowTitle(app, flow) : s.title;
  return h('div', { class: 'tc-in' },
    h('div', { class: 'tc-top' },
      h('span', { class: 'tc-kind k-' + s.kind }, kind),
      h('span', { class: 'tc-step' }, `${m.index + 1}/${m.stops.length}`),
      dots(m, cb),
      h('button', { class: 'icon-btn tc-close', type: 'button', title: 'Zakończ obchód (Esc)', 'aria-label': 'Zakończ obchód', html: icon('close'), onclick: () => cb.leave() })),
    h('h2', { class: 'tc-title', title: s.title }, title),
    s.reason ? h('p', { class: 'tc-reason' }, s.reason) : null,
    detail(app, s, cb),
    h('div', { class: 'tc-bottom' },
      h('div', { class: 'tc-acts' }, ...acts.map((a, i) => h('button', {
        class: 'btn small' + (i === 0 && a !== 'look' && a !== 'allow-flow' && a !== 'forbid-flow' ? ' primary' : '') + (a === 'allow-flow' ? ' allow' : a === 'forbid-flow' ? ' forbid' : ''), type: 'button',
        disabled: (a === 'allow-flow' || a === 'forbid-flow') && app.plan.busy,
        title: a === 'look' ? 'Obchód czeka, możesz swobodnie oglądać mapę (O wraca)' : undefined, onclick: () => cb.action(a, s),
      }, ACTION_ICON[a] ? h('span', { class: 'ico-wrap', html: icon(ACTION_ICON[a]!) }) : null, ACTION_LABEL[a]))),
      h('div', { class: 'tc-judge', role: 'group', 'aria-label': 'Czy ten przystanek był wart Twojego czasu?' },
        h('button', { class: 'btn small j-back', type: 'button', title: 'Poprzedni przystanek (←)', 'aria-label': 'Poprzedni przystanek', disabled: m.index === 0, onclick: () => cb.back() },
          h('span', { class: 'ico-wrap', html: icon('back') })),
        h('button', { class: 'btn small j-useful' + (s.rating === 'useful' ? ' on' : ''), type: 'button', title: 'Przydatne: ten przystanek był wart uwagi (U)', onclick: () => cb.judge('useful') },
          h('span', { class: 'ico-wrap', html: icon('accept') }), 'Przydatne', h('kbd', null, 'U')),
        h('button', { class: 'btn small j-noise' + (s.rating === 'noise' ? ' on' : ''), type: 'button', title: 'Szum: nie pokazuj tego przez 14 dni (N)', onclick: () => cb.judge('noise') },
          h('span', { class: 'ico-wrap', html: icon('cross') }), 'Szum', h('kbd', null, 'N')),
        h('button', { class: 'btn small j-next', type: 'button', title: 'Dalej bez oceny (→ albo Spacja)', onclick: () => cb.judge('skip') },
          'Dalej', h('span', { class: 'ico-wrap', html: icon('next') }))),
      h('p', { class: 'tc-swipe muted small', 'aria-hidden': 'true' }, 'Przesuń kartę w lewo: dalej · w prawo: wstecz')));
}

export function endCard(app: App, m: TourMachine, onClose: () => void, onAgain: () => void, onRestart: () => void): HTMLElement {
  if (!m.stops.length) {
    return h('div', { class: 'tc-in tc-end' },
      h('div', { class: 'tc-top' }, h('span', { class: 'tc-kind' }, 'Obchód')),
      h('h2', { class: 'tc-title' }, 'Dziś nie ma czego obchodzić.'),
      h('p', { class: 'tc-reason' }, 'Agenci nie zostawili decyzji, kłopotów ani osiedli, które potrzebują Twojego oka. Mapa jest spokojna.'),
      h('div', { class: 'tc-bottom' }, h('button', { class: 'btn primary', type: 'button', onclick: onClose }, 'Wróć do mapy')));
  }
  const sm = m.summary();
  const rate = hitRate(app.insights.data?.tourStats);
  const items: string[] = [];
  items.push(ratedLine(sm, m.stops.length));
  if (sm.rules) items.push(`${sm.rules} ${plural(sm.rules, 'reguła', 'reguły', 'reguł')} planu: ${plural(sm.rules, 'to pytanie już nie wróci', 'te pytania już nie wrócą', 'te pytania już nie wrócą')}`);
  if (sm.drafts) items.push(`${sm.drafts} ${plural(sm.drafts, 'zlecenie refaktoru skopiowane', 'zlecenia refaktoru skopiowane', 'zleceń refaktoru skopiowanych')}`);
  if (!sm.rules && !sm.drafts) items.push('bez nowych reguł i zleceń');
  return h('div', { class: 'tc-in tc-end' },
    h('div', { class: 'tc-top' }, h('span', { class: 'tc-kind' }, 'Koniec obchodu'), dots(m, { goTo: (i) => { m.goTo(i); onAgain(); } } as TourCallbacks)),
    h('h2', { class: 'tc-title' }, 'Obchód zakończony'),
    h('ul', { class: 'tc-done' }, ...items.map((t) => h('li', null, t))),
    rate ? h('p', { class: 'tc-rate' }, h('b', null, rate), h('span', { class: 'muted' }, ' · Twoje oceny uczą obchód, co jest szumem')) : null,
    h('div', { class: 'tc-bottom' }, h('div', { class: 'tc-acts' },
      h('button', { class: 'btn primary tc-end-close', type: 'button', onclick: onClose }, 'Wróć do mapy'),
      h('button', { class: 'btn tc-restart', type: 'button', title: 'Obchód jeszcze raz od pierwszego przystanku', onclick: onRestart },
        h('span', { class: 'ico-wrap', html: icon('repeat') }), 'Zacznij od nowa'))));
}
