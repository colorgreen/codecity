// The lens bar, always at the bottom of the map on wide screens, like the overlays of a city game: how the buildings are
// coloured ("Kolory budynków", one at a time) and what else stands on the map ("Warstwy", each on or off). Above the
// tiles one line says what the colours mean. Phones have the same rows in "⋯".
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
const IN_PR = 'W przeglądzie PR-a kolory budynków pokazują jego zmiany';

export class LensBar {
  el: HTMLElement;
  private key = h('div', { class: 'lb-key' });
  private lenses = h('div', { class: 'lb-group', role: 'group', 'aria-label': 'Kolory budynków' });
  private layers = h('div', { class: 'lb-group lb-layers', role: 'group', 'aria-label': 'Warstwy' });
  private sig = '';

  constructor(private app: App) {
    this.el = h('div', { class: 'lensbar-wrap', hidden: true }, h('section', { class: 'lensbar', 'aria-label': 'Soczewki mapy' }, this.key,
      h('div', { class: 'lb-tiles' }, this.lenses, this.layers)));
  }

  render(): void {
    const app = this.app, ly = app.layers, turn = !!app.turnCtl.turn;
    this.el.hidden = !app.world || app.compact || app.prefab.open;
    document.body.classList.toggle('has-lensbar', !this.el.hidden);
    if (this.el.hidden) return;
    const flows = !!app.world?.flows.length && app.shown === 'plan';
    const sig = `${app.lens}|${app.insights.available}|${ly.quality}|${ly.deps}|${ly.agents}|${ly.foreign}|${ly.flows}|${flows}|${app.depShow.internal}|${app.shown}|${app.theme.name}|${turn}`;
    if (sig === this.sig) return;
    this.sig = sig;
    const focused = (document.activeElement as HTMLElement | null)?.dataset?.lb;
    const tile = (id: string, ico: string, label: string, on: boolean, title: string, f: () => void, disabled = false) => h('button', { class: 'lb-tile', type: 'button', 'data-lb': id,
      'aria-pressed': String(on), 'aria-label': label, title, disabled, onclick: f }, h('span', { class: 'ico-wrap', html: icon(ico) }), h('span', { class: 'lb-l' }, label));
    this.lenses.replaceChildren(...offeredLenses(INSIGHT_LENSES, LENSES, app.insights.available).map((l) => tile('l-' + l.id, LENS_ICO[l.id], LENS_SHORT[l.id] ?? l.label, app.lens === l.id && !turn,
      turn ? IN_PR : 'Kolory budynków: ' + l.label, () => app.setLens(l.id), turn)));
    // the layer "Zależności" lives on the plan, where the flows are
    this.layers.replaceChildren(...LAYER_ORDER.filter((l) => l !== 'deps' || app.shown === 'plan').map((l: MapLayer) => {
      const on = ly[l], info = LAYER_INFO[l];
      return tile('ly-' + l, info.icon, info.label, on, `Warstwa ${info.label}: ${info.title}. Kliknij, żeby ${on ? 'schować' : 'pokazać'}.`, () => app.setLayer(l, !on));
    }));
    const sub = ly.deps && app.shown === 'plan' ? [
      flows ? h('button', { class: 'btn small', type: 'button', 'data-lb': 'flows', 'aria-pressed': String(ly.flows), title: 'Przewody między osiedlami i miastami',
        onclick: () => { app.layers.flows = !app.layers.flows; app.sync(); } }, 'Między osiedlami') : null,
      depToggle(app, 'internal', 'btn small', 'W osiedlu')] : [];
    this.key.replaceChildren(h('div', { class: 'lb-means' }, ...(turn ? [IN_PR] : this.lensKey())), h('div', { class: 'lb-sub' }, ...sub.filter((x): x is HTMLButtonElement => !!x)));
    if (focused) this.el.querySelector<HTMLElement>(`[data-lb="${focused}"]`)?.focus({ preventScroll: true });
  }

  /** What the colours of the active lens mean, in one line. */
  private lensKey(): (HTMLElement | string)[] {
    const l = this.app.lens;
    if (l === 'kind') return ['Kolor to rodzaj pliku: ', h('button', { class: 'link', type: 'button', onclick: () => this.app.hud.toggleLegend() }, 'legenda')];
    if (l === 'critical') return (['critical', 'bad', 'watch', 'ok'] as AttentionLevel[]).map((x) => h('span', { class: 'lb-lvl' }, h('span', { class: 'sw', style: `background:${toCss(LEVEL_COLORS[x])}` }), LEVEL_LABEL[x]));
    const [a, b] = RAMP_ENDS[l]!;
    return [h('span', null, a), h('span', { class: 'ramp', style: `background:linear-gradient(90deg,${[0, 0.5, 1].map((t) => toCss(ramp(RAMPS[l], t))).join(',')})` }), h('span', null, b)];
  }
}
