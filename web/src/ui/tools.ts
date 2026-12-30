// The map tools, bottom left like in a city builder: the layers (all off by default: the clean map), the building colours
// folded under one control, views with the compass, and the small windows (camera, legend, help, prod mode). Phones keep
// only the compass and the views on the map; the rest is in "⋯".
import type { App } from '../app/app';
import { h } from './dom';
import { icon } from './icons';
import { INSIGHT_LENSES, LENSES, LEVEL_COLORS, RAMPS, ramp, toCss, type Lens } from '../logic/lens';
import { LEVEL_LABEL } from '../logic/insights';
import type { AttentionLevel } from '../types';
import { depToggle } from './depToggles';
import { LAYER_INFO, LAYER_ORDER, offeredLenses, type MapLayer } from '../logic/mapLayers';

const LENS_ICO: Record<Lens, string> = { critical: 'alert', agents: 'agent', kind: 'area', complexity: 'complexity', size: 'size', activity: 'repeat', shared: 'coupling' };
const LENS_SHORT: Partial<Record<Lens, string>> = { critical: 'Krytyczne', agents: 'Agenci', shared: 'Wspólne' };
const RAMP_ENDS: Partial<Record<Lens, [string, string]>> = { complexity: ['prosty', 'złożony'], size: ['mały', 'duży'], activity: ['spokojny', 'często zmieniany'],
  shared: ['jedno osiedle', 'wiele osiedli'], agents: ['mało pracy agentów', 'najwięcej'] };

export class MapTools {
  el: HTMLElement;
  private lenses = h('div', { class: 'mt-lenses', role: 'group', 'aria-label': 'Kolory budynków' });
  private key = h('div', { class: 'mt-key' });
  private layers = h('div', { class: 'mt-row mt-layers', role: 'group', 'aria-label': 'Warstwy' });
  /** "Między osiedlami" and "W osiedlu": the switches inside the layer "Zależności" */
  private sub = h('div', { class: 'mt-row mt-layers mt-sub', role: 'group', 'aria-label': 'Zależności na mapie' });
  private colours: HTMLDetailsElement;
  private coloursSum = h('span', { class: 'mt-col-now' });
  /** "Kolory budynków" unfolded (closed by default: the tool area stays small) */
  private coloursOpen = false;
  private needle = h('span', { class: 'needle', html: icon('compass') });
  private sig = '';

  constructor(private app: App, windows: HTMLElement[]) {
    const view = (label: string, title: string, short: string, f: () => void) => h('button', { class: 'btn view', type: 'button', title, 'aria-label': title, onclick: f },
      h('span', { class: 'v-long' }, label), h('span', { class: 'v-short', 'aria-hidden': 'true' }, short));
    this.el = h('div', { class: 'corner', 'aria-label': 'Narzędzia mapy' },
      h('section', { class: 'mt-sec' }, h('h3', null, 'Warstwy'), this.layers, this.sub),
      h('section', { class: 'mt-sec' },
        this.colours = h('details', { class: 'mt-colours', ontoggle: (e: Event) => { this.coloursOpen = (e.target as HTMLDetailsElement).open; } },
          h('summary', null, h('span', { class: 'mt-col-t' }, 'Kolory budynków'), this.coloursSum), this.lenses), this.key),
      h('button', { class: 'compass', type: 'button', title: 'Obróć na północ', 'aria-label': 'Kompas: obróć na północ', onclick: () => app.preset('north') }, this.needle, h('span', { class: 'n' }, 'N')),
      h('nav', { class: 'views', 'aria-label': 'Widoki' },
        view('Cała kraina', 'Cała kraina (Home)', '⌂', () => app.preset('land')), view('Z góry', 'Widok z góry', '▦', () => app.preset('plan')),
        view('Izometria', 'Widok izometryczny', '◇', () => app.preset('iso')), view('Z ulicy', 'Widok z poziomu ulicy', '⛯', () => app.preset('street'))),
      h('div', { class: 'corner-row' }, ...windows));
  }

  render(): void {
    const app = this.app;
    const flows = !!app.world?.flows.length && app.shown === 'plan';
    const ly = app.layers;
    const sig = `${app.lens}|${app.insights.available}|${ly.quality}|${ly.deps}|${ly.agents}|${ly.foreign}|${ly.flows}|${flows}|${app.depShow.internal}|${app.shown}|${app.theme.name}`;
    if (sig === this.sig) return;
    this.sig = sig;
    const focused = (document.activeElement as HTMLElement | null)?.dataset?.mt;
    const list = offeredLenses(INSIGHT_LENSES, LENSES, app.insights.available, ly);
    this.colours.open = this.coloursOpen;
    this.coloursSum.textContent = [...INSIGHT_LENSES, ...LENSES].find((l) => l.id === app.lens)?.label ?? '';
    this.lenses.replaceChildren(...list.map((l) => h('button', { class: 'mt-tile', type: 'button', 'data-mt': 'l-' + l.id, 'aria-pressed': String(app.lens === l.id), title: 'Kolory budynków: ' + l.label,
      onclick: () => app.setLens(l.id) }, h('span', { class: 'ico-wrap', html: icon(LENS_ICO[l.id]) }), h('span', null, LENS_SHORT[l.id] ?? l.label))));
    this.key.replaceChildren(...this.lensKey());
    // the layer "Zależności" lives on the plan, where the flows are
    const offered = LAYER_ORDER.filter((l) => l !== 'deps' || app.shown === 'plan');
    this.layers.replaceChildren(...offered.map((l) => this.layerButton(l)));
    const subOn = ly.deps && app.shown === 'plan';
    this.sub.replaceChildren(...(subOn ? [
      flows ? h('button', { class: 'btn small', type: 'button', 'data-mt': 'flows', 'aria-pressed': String(ly.flows), title: 'Przewody między osiedlami i miastami',
        onclick: () => { app.layers.flows = !app.layers.flows; app.sync(); } }, h('span', { class: 'ico-wrap', html: icon('flow') }), 'Między osiedlami') : null,
      depToggle(app, 'internal', 'btn small', 'W osiedlu')].filter((x): x is HTMLButtonElement => !!x) : []));
    this.sub.hidden = !subOn;
    if (focused) this.el.querySelector<HTMLElement>(`[data-mt="${focused}"]`)?.focus({ preventScroll: true });
  }

  private layerButton(l: MapLayer): HTMLButtonElement {
    const app = this.app, on = app.layers[l], info = LAYER_INFO[l];
    return h('button', { class: 'btn small mt-layer', type: 'button', 'data-mt': 'ly-' + l, 'aria-pressed': String(on),
      title: `${info.label}: ${info.title}. Kliknij, żeby ${on ? 'schować' : 'pokazać'}.`, onclick: () => app.setLayer(l, !on) },
    h('span', { class: 'ico-wrap', html: icon(info.icon) }), info.label);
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
