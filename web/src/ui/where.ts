// "Gdzie patrzeć": the owner's short list, docked left under the top bar (wide screens: the left column of the frame).
// By default only his steps: decisions waiting for him, PRs with a problem, and a compact "W toku" (the other open
// PRs); one calm line when there is nothing. The layer "Jakość kodu" adds the worst estates, the watch hint and the
// walk's invitation; with it (or "Zależności") one fold holds the plan and the totals of the window. Collapsible, remembers its state. The lenses stand under it, in the map tools (ui/tools.ts). Hover lights the place on the map, a click flies there and opens the card.
// Built as one "view" of the owner's panel so later rounds (the walk, the plan, the chronicle) can add theirs.
import type { App } from '../app/app';
import type { Sel } from '../app/state';
import type { AttentionLevel, Insights } from '../types';
import { h, plural } from './dom';
import { icon } from './icons';
import { ageLabel, dec1, panelCaps, SITE_STATUS } from '../logic/insights';
import { planSummary } from '../logic/plan';
import { FLAG_LABEL, flowTone } from '../logic/flows';
import { flowTitle } from './cards/flow';
import { MARKER_COLORS, toCss } from '../logic/lens';
import { dragToClose } from './sheet';
import { walkMinutes } from '../logic/tour';
import { siteFamily, walkStops } from '../logic/mapLayers';

const KEY = 'codecity:where:collapsed';
const INVITE_KEY = 'codecity:invite:seen';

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

/** Money as the owner reads it: "935 USD", "12 USD", "4,86 USD". */
export function usdShort(v: number): string {
  return (v >= 10 ? Math.round(v).toString() : v.toFixed(2).replace('.', ',')) + ' USD';
}

export class WherePanel {
  el: HTMLElement;
  private head: HTMLButtonElement;
  private body: HTMLElement;
  private loose: HTMLElement;
  private tourBtn: HTMLButtonElement;
  collapsed: boolean;
  /** the state the owner had before a view over the map folded the panel (restored afterwards) */
  private saved: boolean | null = null;
  /** phones: the list is open as a bottom sheet (else only the chip row shows) */
  sheetOpen = false;
  /** phones: the chip row at the bottom edge ("Gdzie patrzeć · ? 3 · ⬣ 1 · ▲ 6" and the walk) */
  chips: HTMLElement;
  private chipSum: HTMLButtonElement;
  private chipWalk: HTMLButtonElement;
  private invite: HTMLElement;
  private sheetHead: HTMLElement;
  private sig = '';
  /** sections showing every row instead of the first few */
  private open = new Set<string>();
  /** the fold with construction sites, the plan and the numbers (closed by default) */
  private foldOpen = false;

  constructor(root: HTMLElement, private app: App) {
    let c = false;
    try { c = localStorage.getItem(KEY) === '1'; } catch { /* private mode */ }
    this.collapsed = c;
    this.head = h('button', { class: 'wh-head', type: 'button', 'aria-controls': 'where-body', onclick: () => this.toggle() });
    this.tourBtn = h('button', { class: 'btn primary wh-tour', type: 'button', onclick: () => { this.seenInvite(); this.sheetOpen = false; this.app.tour.toggle(); } });
    this.body = h('div', { class: 'wh-body', id: 'where-body' });
    this.invite = h('div', { class: 'wh-invite', hidden: true, role: 'note' });
    // phones: a drag handle and a close button over the sheet
    const grip = h('button', { class: 'sheet-grip', type: 'button', 'aria-label': 'Zamknij listę', onclick: () => this.closeSheet() });
    this.sheetHead = h('div', { class: 'wh-sheet-head' }, grip,
      h('button', { class: 'icon-btn sheet-close', type: 'button', 'aria-label': 'Zamknij listę', title: 'Zamknij', html: icon('close'), onclick: () => this.closeSheet() }));
    this.el = h('aside', { class: 'where', hidden: true, 'aria-label': 'Gdzie patrzeć' }, this.sheetHead, this.head, this.invite, h('div', { class: 'wh-tour-row' }, this.tourBtn), this.body);
    dragToClose(this.el, grip, () => this.closeSheet());
    this.loose = h('div', { class: 'wh-loose', hidden: true, 'aria-label': 'Decyzje bez miejsca na mapie' });
    this.chipSum = h('button', { class: 'wh-chip-sum', type: 'button', 'aria-haspopup': 'dialog', onclick: () => this.openSheet() });
    this.chipWalk = h('button', { class: 'btn primary wh-chip-walk', type: 'button', onclick: () => { this.seenInvite(); this.app.tour.toggle(); } });
    this.chips = h('div', { class: 'wh-chips', hidden: true }, this.chipSum, this.chipWalk);
    (root.querySelector('.leftdock') ?? root).prepend(this.el);
    root.append(this.loose, this.chips);
  }

  toggle(): void {
    if (this.app.compact) { if (this.sheetOpen) this.closeSheet(); else this.openSheet(); return; }
    this.collapsed = !this.collapsed;
    // folded by a view over the map: the owner's choice now is what comes back afterwards
    if (this.saved !== null) this.saved = this.collapsed;
    else try { localStorage.setItem(KEY, this.collapsed ? '1' : '0'); } catch { /* private mode */ }
    this.render(true);
  }

  openSheet(): void { this.sheetOpen = true; this.render(true); this.app.stage.wake(); }
  closeSheet(): void { if (!this.sheetOpen) return; this.sheetOpen = false; this.render(true); }

  /** The window switched between phone and desktop arrangements. */
  onLayout(): void { this.sheetOpen = false; this.sig = ''; }

  private seenInvite(): void {
    try { localStorage.setItem(INVITE_KEY, '1'); } catch { /* private mode */ }
    this.invite.hidden = true;
  }

  /** One-time invitation to start the day with the walk (no modal: a strip in the panel / over the chip row). */
  private renderInvite(ins: Insights): void {
    let seen = false;
    try { seen = localStorage.getItem(INVITE_KEY) === '1'; } catch { seen = true; }
    const n = walkStops(ins.tour, this.app.layers).length;
    // the promotion of the walk belongs to "Jakość kodu": the clean map does not advertise
    const show = !seen && n > 0 && this.app.layers.quality && !this.app.nav.active && !this.app.help.shown && !this.app.sel;
    this.invite.hidden = !show;
    document.body.classList.toggle('has-invite', show);
    if (!show) return;
    this.invite.replaceChildren(
      h('span', { class: 'ico-wrap', html: icon('walk') }),
      h('span', { class: 'wi-text' }, h('b', null, 'Zacznij dzień od obchodu'), ` · ${n} ${plural(n, 'przystanek', 'przystanki', 'przystanków')} · ok. ${walkMinutes(n)} min`,
        this.app.help.seen ? null : h('button', { class: 'link wi-help', type: 'button', onclick: () => this.app.help.show() }, 'Jak czytać mapę?')),
      h('button', { class: 'btn primary small wi-go', type: 'button', onclick: () => { this.seenInvite(); this.app.tour.start(); } }, 'Obchód'),
      h('button', { class: 'icon-btn wi-x', type: 'button', 'aria-label': 'Nie teraz', title: 'Nie teraz', html: icon('close'), onclick: () => { this.seenInvite(); this.render(true); } }));
  }

  /** Phones: the chip row with the counts and the walk. */
  private renderChips(ins: Insights | null, show: boolean): void {
    const app = this.app;
    const on = show && app.compact && !this.sheetOpen && !app.nav.active && !app.side.current && !(app.matrix.open && !app.matrix.min) && !app.panel.isOpen;
    this.chips.hidden = !on;
    document.body.classList.toggle('has-chips', on);
    if (!on || !ins) { document.body.style.setProperty('--chips-h', '0px'); return; }
    requestAnimationFrame(() => document.body.style.setProperty('--chips-h', (this.chips.hidden ? 0 : this.chips.offsetHeight) + 'px'));
    this.chipSum.replaceChildren(h('span', { class: 'wh-title' }, 'Gdzie patrzeć'), h('span', { class: 'wh-sum' }, ...this.summary(ins)),
      h('span', { class: 'wh-chev', 'aria-hidden': 'true' }, '▴'));
    this.chipSum.setAttribute('aria-label', 'Gdzie patrzeć: ' + this.summaryText(ins) + '. Otwórz listę.');
    const n = app.walkStops().length;
    this.chipWalk.hidden = !n && !app.tour.m.paused;
    this.chipWalk.replaceChildren(h('span', { class: 'ico-wrap', html: icon('walk') }), app.tour.m.paused ? 'Wróć do obchodu' : 'Obchód');
    this.chipWalk.classList.toggle('quiet', !n && !app.tour.m.paused);
    this.chipWalk.title = app.tour.m.paused ? 'Wróć do obchodu' : n ? `Obchód: ${n} ${plural(n, 'przystanek', 'przystanki', 'przystanków')}, ok. ${walkMinutes(n)} min` : 'Nic dziś nie wymaga obchodu';
  }

  private summaryText(ins: Insights): string {
    const crit = ins.areas.filter((a) => a.level === 'critical').length, bad = ins.areas.filter((a) => a.level === 'bad').length;
    const probs = ins.sites.filter((s) => siteFamily(s.status) === 'problem').length;
    return [`${ins.decisions.length} ${plural(ins.decisions.length, 'decyzja czeka', 'decyzje czekają', 'decyzji czeka')}`,
      `${probs} ${plural(probs, 'PR z problemem', 'PR-y z problemem', 'PR-ów z problemem')}`,
      ...(this.app.layers.quality ? [`${crit} ${plural(crit, 'krytyczne osiedle', 'krytyczne osiedla', 'krytycznych osiedli')}`, `${bad} ${plural(bad, 'złe osiedle', 'złe osiedla', 'złych osiedli')}`] : [])].join(', ');
  }

  render(force = false): void {
    const app = this.app, ins = app.insights.own;
    const avail = !!ins && !!app.world && !app.prefab.open;
    // a view over the map (a PR, a process, the walk, the chronicle) folds the panel to its header; afterwards it
    // comes back as the owner had it
    const busy = app.nav.active;
    if (busy && this.saved === null) { this.saved = this.collapsed; this.collapsed = true; this.sheetOpen = false; }
    else if (!busy && this.saved !== null) { this.collapsed = this.saved; this.saved = null; }
    // a list of the left column ("Procesy", "Pull requesty", ui/sideList.ts) stands in its place
    const show = avail && !app.side.current && (!app.compact || this.sheetOpen);
    this.el.hidden = !show;
    this.el.classList.toggle('sheet', app.compact);
    document.body.classList.toggle('has-where', show);
    document.body.classList.toggle('where-sheet', show && app.compact);
    this.renderChips(ins, avail);
    this.placeInvite();
    if (ins && avail && (show || !this.chips.hidden)) this.renderInvite(ins);
    else { this.invite.hidden = true; document.body.classList.remove('has-invite'); }
    if (!show || !ins) { this.loose.hidden = true; return; }
    const sel = app.sel ? `${app.sel.t}:${app.sel.id}` : '';
    const n = app.walkStops().length;
    // no stops (and no walk to come back to): no button
    (this.tourBtn.parentElement as HTMLElement).hidden = !n && !app.tour.active;
    this.tourBtn.replaceChildren(h('span', { class: 'ico-wrap', html: icon('walk') }),
      app.tour.walking ? 'Zakończ obchód' : app.tour.m.paused ? 'Wróć do obchodu' : n ? `Obchód · ${n} ${plural(n, 'przystanek', 'przystanki', 'przystanków')}` : 'Obchód · dziś spokojnie',
      h('kbd', null, 'O'));
    this.tourBtn.classList.toggle('quiet', (!n && !app.tour.m.paused) || app.tour.walking);
    this.tourBtn.title = n ? 'Przejdź po miejscach, które dziś potrzebują Twojego oka (O)' : 'Nic dziś nie wymaga obchodu (O)';
    const plan = app.plan.data;
    const folded = this.collapsed && !app.compact;
    const sig = `${ins.generatedAt}|${ins.sha}|${app.lens}|${app.layers.quality}|${app.layers.deps}|${app.layers.foreign}|${folded}|${sel}|${app.key}|${app.nav.active}|${plan ? plan.rules.map((r) => r.id + r.verdict).join(',') + plan.undecided.length : '-'}|${window.innerHeight < 820}|${app.layout}`;
    if (!force && sig === this.sig) return;
    this.sig = sig;
    this.el.classList.toggle('collapsed', folded);
    this.head.setAttribute('aria-expanded', String(!this.collapsed));
    this.head.replaceChildren(...[
      h('span', { class: 'wh-title' }, 'Gdzie patrzeć'),
      h('span', { class: 'wh-sum' }, ...this.summary(ins)),
      ...(app.compact ? [] : [h('kbd', { title: 'Klawisz G' }, 'G'), h('span', { class: 'wh-chev', 'aria-hidden': 'true' }, folded ? '▸' : '▾')])]);
    this.head.title = app.compact ? '' : folded ? 'Rozwiń listę (G)' : 'Zwiń listę (G)';
    this.head.disabled = app.compact;
    this.body.hidden = folded;
    if (!folded) {
      this.body.replaceChildren(...this.content(ins, false));
      // Tall enough by the rule of thumb but the content still does not fit: fall back to compact rows (a phone's
      // sheet scrolls instead and keeps the roomy rows for the fingers)
      if (!app.compact && !this.el.classList.contains('compact') && this.body.scrollHeight > this.body.clientHeight + 2) this.body.replaceChildren(...this.content(ins, true));
    }
    this.renderLoose(ins);
  }

  /** The invitation sits in the panel on wide screens and over the chip row on phones. */
  private placeInvite(): void {
    const want = this.app.compact && !this.sheetOpen ? this.chips : this.el;
    if (this.invite.parentElement === want) return;
    if (want === this.el) this.el.insertBefore(this.invite, this.el.querySelector('.wh-tour-row'));
    else this.chips.prepend(this.invite);
  }

  /** Counts shown in the header (also when collapsed). */
  private summary(ins: Insights): Node[] {
    const crit = ins.areas.filter((a) => a.level === 'critical').length, bad = ins.areas.filter((a) => a.level === 'bad').length;
    const probs = ins.sites.filter((s) => siteFamily(s.status) === 'problem').length;
    const out: Node[] = [];
    if (ins.decisions.length) out.push(h('span', { class: 'sum-dec', title: 'decyzje czekają na Ciebie' }, h('span', { class: 'ico-wrap', html: icon('ask') }), String(ins.decisions.length)));
    if (probs) out.push(h('span', { class: 'sum-prob', title: 'PR-y z problemem' }, h('span', { class: 'ico-wrap', html: icon('cross') }), String(probs)));
    if (!this.app.layers.quality) return out;
    if (crit) out.push(h('span', { class: 'sum-crit', title: 'krytyczne osiedla' }, levelBadge('critical', null), String(crit)));
    if (bad) out.push(h('span', { class: 'sum-bad', title: 'złe osiedla' }, levelBadge('bad', null), String(bad)));
    return out;
  }

  private row(sel: Sel, cls: string, ...children: (Node | null)[]): HTMLElement {
    const on = this.app.sel?.t === sel.t && this.app.sel.id === sel.id;
    return h('li', null, h('button', {
      class: 'wh-row ' + cls + (on ? ' on' : ''), type: 'button',
      // a PR opens its review, like its marker on the map and its row in "Pull requesty"
      onclick: () => { if (this.app.compact) this.sheetOpen = false; if (sel.t === 'site') void this.app.openPr(sel.id); else this.app.select(sel); },
      onpointerenter: () => this.app.hoverMarker(sel), onpointerleave: () => this.app.hoverMarker(null),
      onfocus: () => this.app.hoverMarker(sel), onblur: () => this.app.hoverMarker(null),
    }, ...children));
  }

  /** The first `n` rows, and a quiet "show all" button when there are more. */
  private capped(key: string, rows: HTMLElement[], n: number, list: 'ul' | 'ol' = 'ul'): Node[] {
    const all = this.open.has(key) || rows.length <= n;
    const more = all ? null : h('button', { class: 'link wh-more', type: 'button', onclick: () => { this.open.add(key); this.render(true); } },
      `Pokaż wszystkie (${rows.length})`);
    const out: Node[] = [h(list, { class: 'wh-list' }, ...(all ? rows : rows.slice(0, n)))];
    if (more) out.push(more);
    return out;
  }

  private content(ins: Insights, squeeze: boolean): Node[] {
    const app = this.app, idx = app.idx!;
    const caps = squeeze ? panelCaps(0) : panelCaps(app.compact ? 1000 : window.innerHeight);
    this.el.classList.toggle('compact', caps.compact);
    const t = ins.totals;
    const totals = ins.hasFriday
      ? h('p', { class: 'wh-totals' },
        h('span', null, `${ins.days} dni`), h('span', null, usdShort(t.costUsd)), h('span', null, `${dec1(t.prs)} PR`),
        h('span', null, `${dec1(t.fixups)} ${plural(Math.round(t.fixups), 'poprawka', 'poprawki', 'poprawek')}`),
        h('span', { title: 'decyzje podjęte przez Ciebie / rozstrzygnięte automatycznie przez agentów' }, `decyzje: Twoje ${dec1(t.ownerDecisions)} · auto ${dec1(t.autoDecisions)}`))
      : h('p', { class: 'wh-totals quiet' }, 'Dane frameworku niepodłączone: wynik liczony tylko z kodu.');
    const decs = app.insights.decisionList();
    const quality = app.layers.quality;
    const problems = ins.sites.filter((st) => siteFamily(st.status) === 'problem');
    const working = ins.sites.filter((st) => siteFamily(st.status) === 'work');
    const decSec = decs.length ? h('section', { class: 'wh-sec' }, h('h3', null, 'Czeka na Ciebie', h('span', { class: 'wh-n' }, String(decs.length))),
      ...this.capped('dec', decs.map((d) => this.row({ t: 'dec', id: d.id }, 'dec',
        h('span', { class: 'wh-ico dec', html: icon('ask') }),
        h('span', { class: 'wh-main' }, h('span', { class: 'wh-name' + (caps.compact ? '' : ' clamp2'), title: d.question }, d.question || d.summary || d.kind),
          h('span', { class: 'wh-meta' }, [d.prNumber !== null ? `PR #${d.prNumber}` : (d.areaIds.length || d.buildingIds.length || d.cityIds.length ? '' : 'bez miejsca na mapie'), d.kind].filter(Boolean).join(' · '))),
        h('span', { class: 'wh-side' }, h('span', { class: 'wh-age', title: 'czeka od' }, ageLabel(d.ageHours))))), caps.dec)) : null;
    const siteRow = (st: Insights['sites'][number], small: boolean, tint = '') => {
      const info = SITE_STATUS[st.status];
      return this.row({ t: 'site', id: st.prId }, 'site st-' + st.status + (small ? ' work' : ''),
        h('span', { class: 'wh-ico site' + (small ? ' work' : '') + tint, style: small ? null : `--st:${info.color}`, html: icon(info.icon) }),
        h('span', { class: 'wh-main' }, h('span', { class: 'wh-name' }, st.number !== null ? h('span', { class: 'pr-num' }, `#${st.number} `) : null, st.title),
          caps.compact || small ? null : h('span', { class: 'wh-meta' }, info.label + (st.draft ? ' · szkic' : ''))),
        caps.compact || small ? h('span', { class: 'wh-side' }, h('span', { class: 'wh-age' }, info.label)) : null);
    };
    const probSec = problems.length ? h('section', { class: 'wh-sec' }, h('h3', null, 'Problem na PR', h('span', { class: 'wh-n' }, String(problems.length))),
      ...this.capped('site', problems.map((st) => siteRow(st, false)), caps.site)) : null;
    // nothing for the owner to do: one calm line (work going on is listed under it)
    const calm = !decs.length && !problems.length
      ? h('p', { class: 'wh-empty wh-clean' }, working.length ? 'Nic nie czeka na Ciebie.' : 'Nic nie czeka. Mapa jest czysta.') : null;
    const workSec = working.length ? h('section', { class: 'wh-sec wh-work' }, h('h3', null, 'W toku', h('span', { class: 'wh-n' }, String(working.length))),
      ...this.capped('work', working.map((st) => siteRow(st, true)), caps.site)) : null;
    // the layer "Cudze": other people's PRs and the questions about them, apart from the owner's own lists and counts
    const others = app.layers.foreign ? app.insights.data : null;
    const fDecs = others?.decisions.filter((d) => d.foreign) ?? [], fSites = others?.sites.filter((s) => s.foreign) ?? [];
    const foreignSec = !others ? null : h('section', { class: 'wh-sec wh-work wh-foreign' }, h('h3', null, 'Cudze', h('span', { class: 'wh-n' }, String(fDecs.length + fSites.length))),
      ...(fDecs.length + fSites.length ? this.capped('foreign', [
        ...fDecs.map((d) => this.row({ t: 'dec', id: d.id }, 'dec', h('span', { class: 'wh-ico site work foreign', html: icon('ask') }),
          h('span', { class: 'wh-main' }, h('span', { class: 'wh-name', title: d.question }, d.question || d.summary || d.kind)),
          h('span', { class: 'wh-side' }, h('span', { class: 'wh-age', title: 'czeka od' }, ageLabel(d.ageHours))))),
        ...fSites.map((st) => siteRow(st, true, ' foreign'))], caps.site) : [h('p', { class: 'wh-empty' }, 'Nie ma otwartych cudzych PR-ów.')]));
    // the layer "Jakość kodu": the worst estates and the watch hint
    const ranked = ins.ranking.map((id) => app.insights.byArea.get(id)).filter((a): a is NonNullable<typeof a> => !!a);
    const watch = ins.areas.filter((a) => a.level === 'watch').length;
    const rankSec = !quality ? null : h('section', { class: 'wh-sec' }, h('h3', null, 'Najgorsze osiedla', ranked.length ? h('span', { class: 'wh-n' }, String(ranked.length)) : null,
      ranked.length ? h('span', { class: 'wh-keys rank-keys', title: 'klawisze 1–9 skaczą do osiedli z rankingu' }, h('kbd', null, '1'), '–', h('kbd', null, String(Math.min(9, ranked.length)))) : null),
      ...(ranked.length ? this.capped('rank', ranked.map((a, i) => {
        const ar = idx.area(a.areaId);
        return this.row({ t: 'a', id: a.areaId }, 'lvl-' + a.level,
          levelBadge(a.level, i + 1),
          h('span', { class: 'wh-main' },
            h('span', { class: 'wh-name' }, ar?.name ?? a.areaId, h('span', { class: 'wh-path' }, ' ' + (ar?.path ?? ''))),
            a.reasons[0] && !caps.compact ? h('span', { class: 'wh-meta', title: a.reasons.join(' ') }, a.reasons[0]) : null),
          h('span', { class: 'wh-side' }, h('span', { class: 'wh-score', title: 'wynik 0–100' }, String(a.score)),
            null));
      }), caps.rank, 'ol') : [h('p', { class: 'wh-empty' }, 'Żadne osiedle nie wymaga teraz uwagi.')]),
      watch ? h('p', { class: 'wh-foot' }, `${watch} ${plural(watch, 'osiedle', 'osiedla', 'osiedli')} do obserwacji: mała kropka na mapie.`) : null);
    // the plan ("Zależności" or "Jakość kodu") and the window's numbers ("Jakość kodu"): one fold under the lists
    const plan = quality || app.layers.deps ? this.planSection(caps.plan) : null;
    const undecided = app.plan.data && app.world ? planSummary(app.world.flows, app.plan.data).undecided.length : 0;
    const label = [plan ? `plan: do decyzji ${undecided}` : '', quality && ins.hasFriday ? `${ins.days} dni w liczbach` : ''].filter(Boolean).join(' · ');
    const fold = plan || quality ? h('details', { class: 'wh-fold', open: this.foldOpen, ontoggle: (e: Event) => { this.foldOpen = (e.target as HTMLDetailsElement).open; } },
      h('summary', null, h('span', { class: 'wh-fold-t' }, 'Więcej'), h('span', { class: 'wh-fold-sum' }, label)),
      plan, quality ? totals : null) : null;
    return [decSec, probSec, calm, workSec, foreignSec, rankSec, fold].filter((x): x is HTMLElement => !!x);
  }

  /** The land-use plan: what the owner allowed, forbade (and still stands), and the flagged flows still to decide. */
  private planSection(cap: number): HTMLElement | null {
    const app = this.app, plan = app.plan.data;
    if (!plan || !app.world) return null;
    const sum = planSummary(app.world.flows, plan);
    const rows = sum.undecided.map((f) => {
      const tone = flowTone(f.flags);
      return this.row({ t: 'fl', id: f.id }, 'flow',
        h('span', { class: 'wh-ico flow t-' + tone, html: icon('flow') }),
        h('span', { class: 'wh-main' }, h('span', { class: 'wh-name', title: flowTitle(app, f) }, flowTitle(app, f)),
          h('span', { class: 'wh-meta' }, f.flags.map((x) => FLAG_LABEL[x]).join(', '))),
        h('span', { class: 'wh-side' }, h('span', { class: 'wh-score', title: 'importy' }, String(f.imports))));
    });
    return h('section', { class: 'wh-sec' },
      h('h3', null, 'Plan', sum.undecided.length ? h('span', { class: 'wh-n' }, String(sum.undecided.length)) : null,
        h('span', { class: 'wh-keys', title: 'Macierz zależności (M)' }, h('button', { class: 'link', type: 'button', onclick: () => app.matrix.toggle() }, 'macierz'), h('kbd', null, 'M'))),
      h('p', { class: 'wh-plan' },
        h('span', { class: 'pl-allow', title: 'zależności, które dopuściłeś' }, h('span', { class: 'ico-wrap', html: icon('seal') }), `dopuszczone ${sum.allowed}`),
        h('span', { class: 'pl-forbid' + (sum.forbiddenLive ? ' live' : ''), title: 'zakazane przez Ciebie, a wciąż istnieją' }, h('span', { class: 'ico-wrap', html: icon('barrier') }), `zakazane i wciąż są ${sum.forbiddenLive}`),
        h('span', { class: 'pl-open', title: 'podejrzane zależności bez Twojej decyzji' }, `do decyzji ${sum.undecided.length}`)),
      ...(rows.length ? this.capped('plan', rows, cap) : [h('p', { class: 'wh-empty' }, 'Każda podejrzana zależność ma już Twoją decyzję.')]));
  }

  /** Decisions with no place on the map: a small stack next to the panel. */
  private renderLoose(ins: Insights): void {
    const list = ins.decisions.filter((d) => !d.areaIds.length && !d.buildingIds.length && !d.cityIds.length);
    this.loose.hidden = !list.length || this.app.nav.active || !!this.app.side.current;
    if (this.loose.hidden) return;
    this.loose.replaceChildren(h('div', { class: 'wl-title' }, 'Bez miejsca na mapie'),
      ...list.map((d) => h('button', { class: 'wl-item', type: 'button', title: d.question, onclick: () => { this.sheetOpen = false; this.app.select({ t: 'dec', id: d.id }); } },
        h('span', { class: 'ico-wrap', html: icon('ask') }), h('span', { class: 'wl-q' }, d.question))));
  }
}
