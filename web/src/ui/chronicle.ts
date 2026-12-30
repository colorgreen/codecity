// "Kronika": a view (app/nav.ts) with the context bar; a slim chart docked at the bottom, one column per week (height = PRs, stacked by outcome share with a
// pattern per outcome, a thin line = cost). Selecting a week lights up the buildings touched that week and tints the
// estates by its outcome; the week's costliest PRs open their turn. A play button steps through the weeks; "porównaj
// z poprzednim" marks estates touched in both weeks (repeat work). A PR opened from it waits on top ("‹ Kronika").
import type { App } from '../app/app';
import type { Chronicle } from '../types';
import { h, plural } from './dom';
import { icon } from './icons';
import { chronicleBars, defaultWeek, OUTCOME_COL, OUTCOME_LABEL, OUTCOMES, playNext, weekView, type WeekView } from '../logic/chronicle';
import { outcomeChip } from './cards/agent';
import { usdShort } from './where';
import { openTurn } from './cards/insight';

export const WEEKS = 12;
const PLAY_MS = 1200;
const NS = 'http://www.w3.org/2000/svg';

export class ChronicleBar {
  el: HTMLElement;
  /** the chronicle is a view on the map (possibly waiting under a PR opened from it) */
  open = false;
  /** a PR opened from a week stands over it: the chart and the tint wait */
  private suspended = false;
  data: Chronicle | null = null;
  week = -1;
  compare = false;
  private timer: number | null = null;
  private loading = false;
  private key = '';

  constructor(root: HTMLElement, private app: App) {
    this.el = h('section', { class: 'chronicle', hidden: true, 'aria-label': 'Kronika: gdzie budowali agenci' });
    root.append(this.el);
    app.nav.register('chronicle', {
      bar: () => ({ label: 'Kronika', text: `gdzie budowali agenci, ${this.data?.weeks.length ?? WEEKS} tygodni` }),
      backLabel: 'Kronika',
      exit: () => { this.stop(); this.open = false; this.suspended = false; },
      suspend: () => { this.stop(); this.suspended = true; },
      resume: () => { this.suspended = false; },
    });
  }

  /** the chart is on screen (open and not waiting under a PR) */
  get shown(): boolean { return this.open && !this.suspended; }

  get playing(): boolean { return this.timer !== null; }
  get available(): boolean { return !!this.app.source.chronicle && !!this.app.insights.data?.hasFriday; }

  /** What the map shows for the selected week, or null when the chronicle is closed. */
  view(): WeekView | null {
    if (!this.shown || !this.data || this.week < 0) return null;
    return weekView(this.data.weeks, this.week, this.compare);
  }

  toggle(): void { if (this.shown) this.close(); else void this.show(); }

  async show(): Promise<void> {
    const app = this.app;
    if (!app.source.chronicle || !app.world) return;
    // a view: whatever else took over the map gives way, the map as it is comes back with "← Mapa"
    app.nav.enter('chronicle', null);
    this.open = true;
    this.suspended = false;
    app.sel = null;
    if (this.key !== app.key || !this.data) {
      this.loading = true;
      this.render();
      const key = app.key;
      try {
        const d = await app.source.chronicle(key, WEEKS);
        if (app.key !== key) return;
        this.data = d;
        this.key = key;
        this.week = d ? defaultWeek(d.weeks) : -1;
      } catch (e) {
        this.data = null;
        this.el.replaceChildren(h('p', { class: 'err' }, 'Nie udało się wczytać kroniki: ' + ((e as Error).message ?? e)));
      } finally { this.loading = false; }
    }
    app.sync();
  }

  /** Its own close (K): the same as "← Mapa" when nothing waits under it. */
  close(): void { if (this.open) this.app.nav.close('chronicle'); }

  reset(): void { this.stop(); this.open = false; this.suspended = false; this.data = null; this.key = ''; this.week = -1; }

  select(i: number): void {
    if (!this.data) return;
    this.week = Math.max(0, Math.min(this.data.weeks.length - 1, i));
    this.app.sync();
  }

  togglePlay(): void {
    if (this.playing) { this.stop(); this.render(); return; }
    if (this.app.reduced || !this.data) return;
    if (playNext(this.week, this.data.weeks.length) === null) this.week = -1;
    const tick = () => {
      const n = playNext(this.week, this.data?.weeks.length ?? 0);
      if (n === null || !this.shown) { this.stop(); this.render(); return; }
      this.select(n);
    };
    tick();
    this.timer = window.setInterval(tick, PLAY_MS);
    this.render();
  }

  private stop(): void { if (this.timer !== null) { clearInterval(this.timer); this.timer = null; } }

  render(): void {
    const app = this.app;
    this.el.hidden = !this.shown || !!app.prefab.open;
    document.body.classList.toggle('has-chronicle', !this.el.hidden);
    if (this.el.hidden) return;
    if (this.loading) { this.el.replaceChildren(h('p', { class: 'muted ch-load' }, 'Wczytuję kronikę…')); return; }
    const d = this.data;
    if (!d || !d.weeks.length) {
      this.el.replaceChildren(h('div', { class: 'ch-empty' }, h('p', { class: 'muted' }, 'Brak danych kroniki dla tego projektu.'),
        h('button', { class: 'btn small', type: 'button', onclick: () => this.close() }, 'Wróć do mapy')));
      return;
    }
    const bars = chronicleBars(d.weeks);
    const w = d.weeks[this.week];
    const head = h('div', { class: 'ch-head' },
      h('b', null, 'Kronika'), h('span', { class: 'muted' }, ` · ${d.weeks.length} tygodni`),
      h('span', { class: 'ch-key' }, ...OUTCOMES.map((o) => h('span', null, h('span', { class: 'ch-sw o-' + o, style: `--c:${OUTCOME_COL[o]}` }), OUTCOME_LABEL[o])),
        h('span', null, h('span', { class: 'ch-sw cost' }), 'koszt')),
      h('span', { class: 'ch-ctrls' },
        h('button', { class: 'btn small', type: 'button', disabled: app.reduced, 'aria-pressed': String(this.playing),
          title: app.reduced ? 'Odtwarzanie wyłączone (ograniczony ruch)' : 'Odtwarzaj tydzień po tygodniu', onclick: () => this.togglePlay() },
        h('span', { class: 'ico-wrap', html: icon(this.playing ? 'pause' : 'play') }), this.playing ? 'Pauza' : 'Odtwórz'),
        h('label', { class: 'check ch-cmp', title: 'Zaznacz osiedla, w których agenci budowali też tydzień wcześniej (powtórka pracy)' },
          h('input', { type: 'checkbox', checked: this.compare, onchange: (e: Event) => { this.compare = (e.target as HTMLInputElement).checked; app.sync(); } }), 'porównaj z poprzednim')));
    const chart = this.chart(bars);
    const side = w ? h('div', { class: 'ch-week' },
      h('div', { class: 'ch-wtitle' }, h('b', null, `Tydzień od ${bars[this.week].label}`),
        h('span', { class: 'muted' }, ` · ${w.prs} PR · ${usdShort(w.costUsd)} · ${w.fixups} ${plural(w.fixups, 'poprawka', 'poprawki', 'poprawek')}${w.failedWork ? ` · nieudane: ${w.failedWork}` : ''}`),
        bars[this.week].counts ? h('span', { class: 'ch-counts' }, ...OUTCOMES.filter((o) => bars[this.week].counts![o] > 0).map((o) =>
          h('span', null, h('span', { class: 'ch-sw o-' + o, style: `--c:${OUTCOME_COL[o]}` }), `${OUTCOME_LABEL[o]} ${bars[this.week].counts![o]}`))) : null),
      w.top.length ? h('ol', { class: 'ch-top', title: 'Trzy najdroższe PR-y tygodnia' }, ...w.top.slice(0, 3).map((t) => h('li', null, h('button', { class: 'ch-pr', type: 'button', title: 'Otwórz przegląd tego PR-a', onclick: () => void openTurn(app, t.prId) },
        outcomeChip(t.outcome), h('span', { class: 'ch-prt' }, t.number !== null ? h('span', { class: 'pr-num' }, `#${t.number} `) : null, t.title),
        h('span', { class: 'muted ch-prc' }, usdShort(t.costUsd))))))
        : h('p', { class: 'muted small' }, w.prs ? 'Brak listy PR-ów dla tego tygodnia.' : 'Tego tygodnia agenci nic nie budowali.'),
      this.compare ? h('p', { class: 'muted small ch-rep' }, h('span', { class: 'ico-wrap', html: icon('repeat') }), `${weekView(d.weeks, this.week, true).repeat.size} osiedli budowanych też tydzień wcześniej`) : null)
      : null;
    this.el.replaceChildren(head, h('div', { class: 'ch-body' }, chart, side));
    // keep the selected week in view in the scrolling bar
    const on = this.el.querySelector<HTMLElement>('.ch-col.on'), sc = this.el.querySelector<HTMLElement>('.ch-scroll');
    if (on && sc && sc.scrollWidth > sc.clientWidth) sc.scrollLeft = Math.max(0, on.offsetLeft - sc.clientWidth / 2 + on.offsetWidth / 2);
  }

  private chart(bars: ReturnType<typeof chronicleBars>): Element {
    const cols = bars.map((b, i) => h('button', {
      class: 'ch-col' + (i === this.week ? ' on' : '') + (b.empty ? ' empty' : '') + ((bars.length - 1 - i) % 2 ? ' alt' : ''), type: 'button',
      'aria-pressed': String(i === this.week),
      title: `Tydzień od ${b.label}: ${b.prs} PR, ${usdShort(b.costUsd)}` + (b.counts ? ` · czysto ${b.counts.clean}, poprawki ${b.counts.rework}, kłopoty ${b.counts.trouble}`
        : b.prs ? ' · podział według wyników szacowany' : ''),
      onclick: () => { this.stop(); this.select(i); },
    },
    h('span', { class: 'ch-n' }, b.prs ? String(b.prs) : ''),
    h('span', { class: 'ch-stack', style: `height:${Math.max(b.empty ? 0 : 3, b.height * 100).toFixed(1)}%` },
      ...OUTCOMES.filter((o) => b.shares[o] > 0).map((o) => h('span', { class: 'ch-seg o-' + o, style: `height:${(b.shares[o] * 100).toFixed(1)}%;--c:${OUTCOME_COL[o]}` }))),
    h('span', { class: 'ch-l' }, b.label)));
    // the cost line over the columns (a polyline that keeps its stroke when stretched)
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${bars.length * 100} 100`);
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('class', 'ch-cost');
    svg.setAttribute('aria-hidden', 'true');
    const pl = document.createElementNS(NS, 'polyline');
    pl.setAttribute('points', bars.map((b, i) => `${i * 100 + 50},${(100 - b.cost * 100).toFixed(1)}`).join(' '));
    pl.setAttribute('vector-effect', 'non-scaling-stroke');
    svg.append(pl);
    // phones: the weeks scroll sideways at a finger's width each
    return h('div', { class: 'ch-scroll' }, h('div', { class: 'ch-chart', style: `--n:${bars.length}` }, h('div', { class: 'ch-cols' }, ...cols), svg));
  }
}
