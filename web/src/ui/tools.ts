// The map tools, bottom left like in a city builder: lenses as tiles, views with the compass, layers, and the small
// windows (camera, legend, help, prod mode). Phones keep only the compass and the views on the map; the rest is in "⋯".
import type { App } from '../app/app';
import { h } from './dom';
import { icon } from './icons';
import { INSIGHT_LENSES, LENSES, LEVEL_COLORS, RAMPS, ramp, toCss, type Lens } from '../logic/lens';
import { LEVEL_LABEL } from '../logic/insights';
import type { AttentionLevel } from '../types';
import { depToggle } from './depToggles';

const LENS_ICO: Record<Lens, string> = { critical: 'alert', agents: 'agent', kind: 'area', complexity: 'complexity', size: 'size', activity: 'repeat', shared: 'coupling' };
const LENS_SHORT: Partial<Record<Lens, string>> = { critical: 'Krytyczne', agents: 'Agenci', shared: 'Wspólne' };
const RAMP_ENDS: Partial<Record<Lens, [string, string]>> = { complexity: ['prosty', 'złożony'], size: ['mały', 'duży'], activity: ['spokojny', 'często zmieniany'],
  shared: ['jedno osiedle', 'wiele osiedli'], agents: ['mało pracy agentów', 'najwięcej'] };

export class MapTools {
  el: HTMLElement;
  private lenses = h('div', { class: 'mt-lenses', role: 'group', 'aria-label': 'Soczewka kolorów' });
  private key = h('div', { class: 'mt-key' });
  private layers = h('div', { class: 'mt-row mt-layers', role: 'group', 'aria-label': 'Warstwy' });
  private needle = h('span', { class: 'needle', html: icon('compass') });
  private sig = '';

  constructor(private app: App, windows: HTMLElement[]) {
    const view = (label: string, title: string, short: string, f: () => void) => h('button', { class: 'btn view', type: 'button', title, 'aria-label': title, onclick: f },
      h('span', { class: 'v-long' }, label), h('span', { class: 'v-short', 'aria-hidden': 'true' }, short));
    this.el = h('div', { class: 'corner', 'aria-label': 'Narzędzia mapy' },
      h('section', { class: 'mt-sec' }, h('h3', null, 'Soczewka'), this.lenses, this.key),
      h('section', { class: 'mt-sec' }, h('h3', null, 'Warstwy'), this.layers),
      h('button', { class: 'compass', type: 'button', title: 'Obróć na północ', 'aria-label': 'Kompas: obróć na północ', onclick: () => app.preset('north') }, this.needle, h('span', { class: 'n' }, 'N')),
      h('nav', { class: 'views', 'aria-label': 'Widoki' },
        view('Cała kraina', 'Cała kraina (Home)', '⌂', () => app.preset('land')), view('Z góry', 'Widok z góry', '▦', () => app.preset('plan')),
        view('Izometria', 'Widok izometryczny', '◇', () => app.preset('iso')), view('Z ulicy', 'Widok z poziomu ulicy', '⛯', () => app.preset('street'))),
      h('div', { class: 'corner-row' }, ...windows));
  }

  render(): void {
    const app = this.app;
    const flows = !!app.world?.flows.length && app.shown === 'plan';
    const sig = `${app.lens}|${app.insights.available}|${app.layers.flows}|${flows}|${app.depShow.internal}|${app.shown}|${app.theme.name}`;
    if (sig === this.sig) return;
    this.sig = sig;
    const focused = (document.activeElement as HTMLElement | null)?.dataset?.mt;
    const list = app.insights.available ? [...INSIGHT_LENSES, ...LENSES] : LENSES;
    this.lenses.replaceChildren(...list.map((l) => h('button', { class: 'mt-tile', type: 'button', 'data-mt': 'l-' + l.id, 'aria-pressed': String(app.lens === l.id), title: 'Soczewka: ' + l.label,
      onclick: () => app.setLens(l.id) }, h('span', { class: 'ico-wrap', html: icon(LENS_ICO[l.id]) }), h('span', null, LENS_SHORT[l.id] ?? l.label))));
    this.key.replaceChildren(...this.lensKey());
    this.layers.replaceChildren(...[
      flows ? h('button', { class: 'btn small', type: 'button', 'data-mt': 'flows', 'aria-pressed': String(app.layers.flows), title: 'Zależności między osiedlami i miastami',
        onclick: () => { app.layers.flows = !app.layers.flows; app.sync(); } }, h('span', { class: 'ico-wrap', html: icon('flow') }), 'Między osiedlami') : null,
      app.shown === 'plan' ? depToggle(app, 'internal', 'btn small', 'W osiedlu') : null].filter((x): x is HTMLButtonElement => !!x));
    this.layers.parentElement!.hidden = !this.layers.childElementCount;
    if (focused) this.el.querySelector<HTMLElement>(`[data-mt="${focused}"]`)?.focus({ preventScroll: true });
  }

  /** What the colours of the active lens mean, in one line (building kinds are in the legend). */
  private lensKey(): HTMLElement[] {
    const l = this.app.lens;
    if (l === 'kind') return [];
    if (l === 'critical') return (['critical', 'bad', 'watch', 'ok'] as AttentionLevel[]).map((x) => h('span', { class: 'mt-lvl' }, h('span', { class: 'sw', style: `background:${toCss(LEVEL_COLORS[x])}` }), LEVEL_LABEL[x]));
    const [a, b] = RAMP_ENDS[l]!;
    return [h('span', null, a), h('span', { class: 'ramp', style: `background:linear-gradient(90deg,${[0, 0.5, 1].map((t) => toCss(ramp(RAMPS[l], t))).join(',')})` }), h('span', null, b)];
  }

  updateCompass(): void {
    const st = this.app.stage, c = st.rig.cur;
    const a = st.project(c.tx, 0, c.tz), b = st.project(c.tx, 0, c.tz - 10);
    this.needle.style.transform = `rotate(${Math.atan2(b.sx - a.sx, -(b.sy - a.sy))}rad)`;
  }
}
