// "Gdzie patrzeć": the owner's short list, docked left under the top bar. Three sections (decisions waiting for him,
// the worst estates, construction sites), the totals of the window and the owner's lenses. Collapsible, remembers
// its state. Hover lights the place on the map, a click flies there and opens the card.
// Built as one "view" of the owner's panel so later rounds (the walk, the plan, the chronicle) can add theirs.
import type { App } from '../app/app';
import type { Sel } from '../app/state';
import type { AttentionLevel, Insights } from '../types';
import { h, plural } from './dom';
import { icon } from './icons';
import { ageLabel, dec1, LEVEL_LABEL, SITE_STATUS } from '../logic/insights';
import { INSIGHT_LENSES, LEVEL_COLORS, MARKER_COLORS, RAMPS, ramp, toCss } from '../logic/lens';

const KEY = 'codecity:where:collapsed';

/** Small inline badge shaped like the map marker of a level (octagon, triangle, dot). */
export function levelBadge(level: AttentionLevel, rank: number | null): HTMLElement {
  const n = rank ?? '';
  const svg = level === 'critical'
    ? `<svg viewBox="0 0 22 22" width="22" height="22"><polygon points="6.5,1 15.5,1 21,6.5 21,15.5 15.5,21 6.5,21 1,15.5 1,6.5" fill="${toCss(MARKER_COLORS.critical)}"/><text x="11" y="15.2" text-anchor="middle" font-size="11.5" font-weight="800" fill="#fff">${n}</text></svg>`
    : level === 'bad'
      ? `<svg viewBox="0 0 22 22" width="22" height="22"><path d="M11 1.5 21 20 1 20Z" fill="${toCss(MARKER_COLORS.bad)}" stroke-linejoin="round"/><text x="11" y="17.6" text-anchor="middle" font-size="9.5" font-weight="800" fill="#fff">${n}</text></svg>`
      : `<svg viewBox="0 0 22 22" width="22" height="22"><circle cx="11" cy="11" r="${level === 'watch' ? 4.5 : 3.5}" fill="${toCss(MARKER_COLORS[level])}"/></svg>`;
  return h('span', { class: 'lvl-badge lvl-' + level, 'aria-hidden': 'true', html: svg });
}

export function usdShort(v: number): string {
  return '$' + (v >= 100 ? Math.round(v).toString() : v.toFixed(v >= 10 ? 0 : 2).replace('.', ','));
}

export class WherePanel {
  el: HTMLElement;
  private head: HTMLButtonElement;
  private body: HTMLElement;
  private foot: HTMLElement;
  private loose: HTMLElement;
  collapsed: boolean;
  private sig = '';
  /** sections showing every row instead of the first few */
  private open = new Set<string>();

  constructor(root: HTMLElement, private app: App) {
    let c = false;
    try { c = localStorage.getItem(KEY) === '1'; } catch { /* private mode */ }
    this.collapsed = c;
    this.head = h('button', { class: 'wh-head', type: 'button', 'aria-controls': 'where-body', onclick: () => this.toggle() });
    this.body = h('div', { class: 'wh-body', id: 'where-body' });
    this.foot = h('div', { class: 'wh-foot-bar' });
    this.el = h('aside', { class: 'where', hidden: true, 'aria-label': 'Gdzie patrzeć' }, this.head, this.body, this.foot);
    this.loose = h('div', { class: 'wh-loose', hidden: true, 'aria-label': 'Decyzje bez miejsca na mapie' });
    root.append(this.el, this.loose);
  }

  toggle(): void {
    this.collapsed = !this.collapsed;
    try { localStorage.setItem(KEY, this.collapsed ? '1' : '0'); } catch { /* private mode */ }
    this.render(true);
  }

  render(force = false): void {
    const app = this.app, ins = app.insights.data;
    const show = !!ins && !!app.world && !app.prefab.open;
    this.el.hidden = !show;
    document.body.classList.toggle('has-where', show);
    if (!show || !ins) { this.loose.hidden = true; return; }
    const sel = app.sel ? `${app.sel.t}:${app.sel.id}` : '';
    const sig = `${ins.generatedAt}|${ins.sha}|${app.lens}|${this.collapsed}|${sel}|${app.key}|${!!app.turnCtl.turn}`;
    if (!force && sig === this.sig) return;
    this.sig = sig;
    this.el.classList.toggle('collapsed', this.collapsed);
    this.head.setAttribute('aria-expanded', String(!this.collapsed));
    this.head.replaceChildren(
      h('span', { class: 'wh-title' }, 'Gdzie patrzeć'),
      h('span', { class: 'wh-sum' }, ...this.summary(ins)),
      h('kbd', { title: 'Klawisz G' }, 'G'),
      h('span', { class: 'wh-chev', 'aria-hidden': 'true' }, this.collapsed ? '▸' : '▾'));
    this.head.title = this.collapsed ? 'Rozwiń listę (G)' : 'Zwiń listę (G)';
    this.body.hidden = this.collapsed;
    this.foot.hidden = this.collapsed;
    if (!this.collapsed) { this.body.replaceChildren(...this.content(ins)); this.foot.replaceChildren(this.lensBox(ins)); }
    this.renderLoose(ins);
  }

  /** Counts shown in the header (also when collapsed). */
  private summary(ins: Insights): Node[] {
    const crit = ins.areas.filter((a) => a.level === 'critical').length, bad = ins.areas.filter((a) => a.level === 'bad').length;
    const out: Node[] = [];
    if (ins.decisions.length) out.push(h('span', { class: 'sum-dec', title: 'decyzje czekają na Ciebie' }, h('span', { class: 'ico-wrap', html: icon('ask') }), String(ins.decisions.length)));
    if (crit) out.push(h('span', { class: 'sum-crit', title: 'krytyczne osiedla' }, levelBadge('critical', null), String(crit)));
    if (bad) out.push(h('span', { class: 'sum-bad', title: 'złe osiedla' }, levelBadge('bad', null), String(bad)));
    return out;
  }

  private row(sel: Sel, cls: string, ...children: (Node | null)[]): HTMLElement {
    const on = this.app.sel?.t === sel.t && this.app.sel.id === sel.id;
    return h('li', null, h('button', {
      class: 'wh-row ' + cls + (on ? ' on' : ''), type: 'button',
      onclick: () => this.app.select(sel),
      onpointerenter: () => this.app.hoverMarker(sel), onpointerleave: () => this.app.hoverMarker(null),
      onfocus: () => this.app.hoverMarker(sel), onblur: () => this.app.hoverMarker(null),
    }, ...children));
  }

  /** The first `n` rows, and a quiet "show all" button when there are more. */
  private capped(key: string, rows: HTMLElement[], n: number, list: 'ul' | 'ol' = 'ul'): Node[] {
    // a short window shows fewer rows per section so all three section heads stay in view
    if (window.innerHeight < 820) n = Math.max(1, Math.ceil(n / 2));
    const all = this.open.has(key) || rows.length <= n;
    const more = all ? null : h('button', { class: 'link wh-more', type: 'button', onclick: () => { this.open.add(key); this.render(true); } },
      `Pokaż wszystkie (${rows.length})`);
    const out: Node[] = [h(list, { class: 'wh-list' }, ...(all ? rows : rows.slice(0, n)))];
    if (more) out.push(more);
    return out;
  }

  private content(ins: Insights): Node[] {
    const app = this.app, idx = app.idx!;
    const t = ins.totals;
    const totals = ins.hasFriday
      ? h('p', { class: 'wh-totals' },
        h('span', null, `${ins.days} dni`), h('span', null, usdShort(t.costUsd)), h('span', null, `${dec1(t.prs)} PR`),
        h('span', null, `${dec1(t.fixups)} ${plural(Math.round(t.fixups), 'poprawka', 'poprawki', 'poprawek')}`),
        h('span', { title: 'decyzje podjęte przez Ciebie / rozstrzygnięte automatycznie przez agentów' }, `decyzje: Twoje ${dec1(t.ownerDecisions)} · auto ${dec1(t.autoDecisions)}`))
      : h('p', { class: 'wh-totals quiet' }, 'Dane frameworku niepodłączone: wynik liczony tylko z kodu.');
    const decs = app.insights.decisionList();
    const decSec = h('section', { class: 'wh-sec' }, h('h3', null, 'Czeka na Ciebie', decs.length ? h('span', { class: 'wh-n' }, String(decs.length)) : null),
      ...(decs.length ? this.capped('dec', decs.map((d) => this.row({ t: 'dec', id: d.id }, 'dec',
        h('span', { class: 'wh-ico dec', html: icon('ask') }),
        h('span', { class: 'wh-main' }, h('span', { class: 'wh-name clamp2' }, d.question || d.summary || d.kind),
          h('span', { class: 'wh-meta' }, [d.prNumber !== null ? `PR #${d.prNumber}` : (d.areaIds.length || d.buildingIds.length || d.cityIds.length ? '' : 'bez miejsca na mapie'), d.kind].filter(Boolean).join(' · '))),
        h('span', { class: 'wh-side' }, h('span', { class: 'wh-age', title: 'czeka od' }, ageLabel(d.ageHours))))), 2)
        : [h('p', { class: 'wh-empty' }, 'Nic nie czeka. Agenci nie mają do Ciebie pytań.')]));
    const ranked = ins.ranking.map((id) => app.insights.byArea.get(id)).filter((a): a is NonNullable<typeof a> => !!a);
    const watch = ins.areas.filter((a) => a.level === 'watch').length;
    const rankSec = h('section', { class: 'wh-sec' }, h('h3', null, 'Najgorsze osiedla', ranked.length ? h('span', { class: 'wh-n' }, String(ranked.length)) : null,
      ranked.length ? h('span', { class: 'wh-keys', title: 'klawisze 1–9 skaczą do osiedli z rankingu' }, h('kbd', null, '1'), '–', h('kbd', null, String(Math.min(9, ranked.length)))) : null),
      ...(ranked.length ? this.capped('rank', ranked.map((a, i) => {
        const ar = idx.area(a.areaId);
        return this.row({ t: 'a', id: a.areaId }, 'lvl-' + a.level,
          levelBadge(a.level, i + 1),
          h('span', { class: 'wh-main' },
            h('span', { class: 'wh-name' }, ar?.name ?? a.areaId, h('span', { class: 'wh-path' }, ' ' + (ar?.path ?? ''))),
            a.reasons[0] ? h('span', { class: 'wh-meta', title: a.reasons.join(' ') }, a.reasons[0]) : null),
          h('span', { class: 'wh-side' }, h('span', { class: 'wh-score', title: 'wynik 0–100' }, String(a.score)),
            null));
      }), 5, 'ol') : [h('p', { class: 'wh-empty' }, 'Żadne osiedle nie wymaga teraz uwagi.')]),
      watch ? h('p', { class: 'wh-foot' }, `${watch} ${plural(watch, 'osiedle', 'osiedla', 'osiedli')} do obserwacji: mała kropka na mapie.`) : null);
    const siteSec = h('section', { class: 'wh-sec' }, h('h3', null, 'Place budowy', ins.sites.length ? h('span', { class: 'wh-n' }, String(ins.sites.length)) : null),
      ...(ins.sites.length ? this.capped('site', ins.sites.map((st) => {
        const info = SITE_STATUS[st.status];
        return this.row({ t: 'site', id: st.prId }, 'site st-' + st.status,
          h('span', { class: 'wh-ico site', style: `--st:${info.color}`, html: icon(info.icon) }),
          h('span', { class: 'wh-main' }, h('span', { class: 'wh-name' }, st.number !== null ? h('span', { class: 'pr-num' }, `#${st.number} `) : null, st.title),
            h('span', { class: 'wh-meta' }, info.label + (st.draft ? ' · szkic' : ''))));
      }), 4) : [h('p', { class: 'wh-empty' }, 'Żaden PR nie jest teraz otwarty.')]));
    return [totals, decSec, rankSec, siteSec];
  }

  /** The owner's lenses as two buttons, with the key of the active one. */
  private lensBox(ins: Insights): HTMLElement {
    const app = this.app;
    const btns = h('div', { class: 'wh-lenses', role: 'group', 'aria-label': 'Soczewka' },
      ...INSIGHT_LENSES.map((l) => h('button', { class: 'btn small', type: 'button', 'aria-pressed': String(app.lens === l.id), onclick: () => app.setLens(app.lens === l.id ? 'kind' : l.id) }, l.label)));
    let key: Node | null = null;
    if (app.lens === 'critical') {
      key = h('ul', { class: 'wh-key' }, ...(['critical', 'bad', 'watch', 'ok'] as AttentionLevel[]).map((l) =>
        h('li', null, h('span', { class: 'sw', style: `background:${toCss(LEVEL_COLORS[l])}` }), LEVEL_LABEL[l])));
    } else if (app.lens === 'agents') {
      key = h('div', { class: 'wh-ramp' },
        h('span', { class: 'ramp', style: `background:linear-gradient(90deg,${[0, 0.5, 1].map((t) => toCss(ramp(RAMPS.agents, t))).join(',')})` }),
        h('span', { class: 'ramp-l' }, h('span', null, 'mało'), h('span', null, 'najwięcej')),
        h('p', { class: 'wh-foot' }, `Koszt i poprawki agentów w PR-ach osiedla, ostatnie ${ins.days} dni.`));
    }
    return h('div', { class: 'wh-lens' }, h('span', { class: 'lbl-s' }, 'Soczewka'), btns, key);
  }

  /** Decisions with no place on the map: a small stack next to the panel. */
  private renderLoose(ins: Insights): void {
    const list = ins.decisions.filter((d) => !d.areaIds.length && !d.buildingIds.length && !d.cityIds.length);
    this.loose.hidden = !list.length || !!this.app.turnCtl.turn;
    if (this.loose.hidden) return;
    this.loose.replaceChildren(h('div', { class: 'wl-title' }, 'Bez miejsca na mapie'),
      ...list.map((d) => h('button', { class: 'wl-item', type: 'button', title: d.question, onclick: () => this.app.select({ t: 'dec', id: d.id }) },
        h('span', { class: 'ico-wrap', html: icon('ask') }), h('span', { class: 'wl-q' }, d.question))));
  }
}
