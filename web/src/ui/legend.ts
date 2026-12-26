// Legend: building colours under the current lens, map symbols and keyboard help.
import type { App } from '../app/app';
import { h } from './dom';
import { KIND_COLORS, KIND_LABELS, LENS_LEGEND, RAMPS, toCss, ramp } from '../logic/lens';
import { COL } from '../app/sceneSync';
import type { BuildingKind } from '../types';

export class Legend {
  el: HTMLElement;
  button: HTMLButtonElement;
  private body: HTMLElement;
  private lastLens = '';

  constructor(private app: App) {
    this.button = h('button', { class: 'btn view legend-btn', type: 'button', 'aria-expanded': 'false', title: 'Legenda i skróty (?)', onclick: () => this.toggle() }, 'Legenda');
    this.body = h('div', { class: 'lg-body' });
    this.el = h('div', { class: 'legend', hidden: true, role: 'dialog', 'aria-label': 'Legenda' }, this.body);
  }

  toggle(): void {
    this.el.hidden = !this.el.hidden;
    this.button.setAttribute('aria-expanded', String(!this.el.hidden));
    this.render(true);
  }

  render(force = false): void {
    if (this.el.hidden || (!force && this.lastLens === this.app.lens)) return;
    this.lastLens = this.app.lens;
    const sw = (c: number | string, label: string, cls = '') => h('li', null, h('span', { class: 'sw ' + cls, style: `background:${typeof c === 'number' ? toCss(c) : c}` }), label);
    const lens = this.app.lens;
    const colours = lens === 'kind'
      ? h('ul', { class: 'lg-list' }, ...(Object.keys(KIND_COLORS) as BuildingKind[]).map((k) => sw(KIND_COLORS[k], KIND_LABELS[k])))
      : h('div', { class: 'lg-ramp' },
        h('span', { class: 'ramp', style: `background:linear-gradient(90deg,${[0, 0.5, 1].map((t) => toCss(ramp(RAMPS[lens], t))).join(',')})` }),
        h('span', { class: 'ramp-l' }, h('span', null, LENS_LEGEND[lens][0]), h('span', null, LENS_LEGEND[lens][1])));
    this.body.replaceChildren(
      h('h3', null, 'Budynki'), colours,
      h('p', { class: 'muted' }, 'Wysokość = liczba funkcji, podstawa = rozmiar pliku. Miasto = komponent, brama w murze = grupa endpointów.'),
      h('h3', null, 'Na mapie'),
      h('ul', { class: 'lg-list' },
        sw('#f0a830', 'wóz ze skrzynią: żądanie'), sw('#2bb3a0', 'wóz z workiem: odpowiedź'),
        sw(this.app.theme.road, 'droga: wywołanie endpointu'), sw(COL.writer, 'pisze do encji', 'ring'), sw(COL.reader, 'czyta encję', 'ring'),
        sw(COL.caller, 'woła wybrany endpoint', 'ring'), sw('#c8a064', 'rusztowanie: zmiana w PR'),
        sw('#d9433a', 'dymek: poważne'), sw('#f0b429', 'dymek: ostrzeżenie'), sw('#6b8fb5', 'dymek: informacja')),
      h('h3', null, 'Sterowanie'),
      h('ul', { class: 'keys' },
        h('li', null, h('kbd', null, 'lewy'), ' obrót, ', h('kbd', null, 'prawy'), '/', h('kbd', null, 'Shift'), ' przesuwanie, ', h('kbd', null, 'kółko'), ' zoom do kursora'),
        h('li', null, h('kbd', null, 'W A S D'), '/strzałki przesuwanie, ', h('kbd', null, 'Q E'), ' obrót, ', h('kbd', null, 'R F'), ' pochylenie, ', h('kbd', null, '+ −'), ' zoom'),
        h('li', null, h('kbd', null, 'Home'), ' cała kraina, ', h('kbd', null, 'Esc'), ' odznacz, ', h('kbd', null, '/'), ' szukaj, podwójne kliknięcie: przelot'),
        h('li', null, 'Dotyk: jeden palec obrót, dwa palce przesuwanie i szczypanie'),
        h('li', null, 'Tura: ', h('kbd', null, 'N'), '/', h('kbd', null, 'P'), ' następny/poprzedni, ', h('kbd', null, '1'), ' ekipa, ', h('kbd', null, '2'), ' remont, ', h('kbd', null, '3'), ' przyjmij, ', h('kbd', null, '0'), ' cofnij, ', h('kbd', null, 'Spacja'), ' auto')));
  }
}
