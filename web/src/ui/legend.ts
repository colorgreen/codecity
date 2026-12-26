// Legend: building colours under the current lens, map symbols and keyboard help.
import type { App } from '../app/app';
import { h } from './dom';
import { KIND_COLORS, LENS_LEGEND, RAMPS, toCss, ramp } from '../logic/lens';
import { KIND_INFO, KINDS } from '../logic/kinds';
import { COL } from '../app/sceneSync';
import { kindThumbnails } from '../scene/thumbs';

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
    const thumbs = kindThumbnails(this.app.stage.renderer);
    const kinds = h('ul', { class: 'lg-kinds' }, ...KINDS.map((k) => h('li', { 'data-kind': k },
      thumbs.get(k) ? h('img', { class: 'lg-thumb', src: thumbs.get(k)!, alt: '', width: '36', height: '36' }) : h('span', { class: 'lg-thumb' }),
      h('span', { class: 'sw', style: `background:${toCss(KIND_COLORS[k])}` }),
      h('span', { class: 'lg-kind' }, h('b', null, KIND_INFO[k].name), h('span', { class: 'muted' }, KIND_INFO[k].role)))));
    const colours = lens === 'kind'
      ? null
      : h('div', { class: 'lg-ramp' },
        h('span', { class: 'ramp', style: `background:linear-gradient(90deg,${[0, 0.5, 1].map((t) => toCss(ramp(RAMPS[lens], t))).join(',')})` }),
        h('span', { class: 'ramp-l' }, h('span', null, LENS_LEGEND[lens][0]), h('span', null, LENS_LEGEND[lens][1])));
    this.body.replaceChildren(
      h('h3', null, 'Budynki'),
      h('p', { class: 'muted' }, 'Kształt budynku = rola pliku, wielkość = rozmiar pliku (wysokość niczego nie mierzy). Miasto = komponent, brama w murze = grupa endpointów.'),
      ...(colours ? [colours, h('p', { class: 'muted' }, 'Soczewka barwi całe budynki; kształty nadal pokazują rolę pliku.')] : []),
      kinds,
      h('h3', null, 'Na mapie'),
      h('ul', { class: 'lg-list' },
        sw('#f0a830', 'wóz ze skrzynią: żądanie'), sw('#2bb3a0', 'wóz z workiem: odpowiedź'),
        sw(this.app.theme.road, 'droga: wywołanie endpointu'), sw(COL.writer, 'pisze do encji', 'ring'), sw(COL.reader, 'czyta encję', 'ring'),
        sw(COL.caller, 'woła wybrany endpoint', 'ring'), sw('#f0a02a', 'rusztowanie i dźwig: zmiana w PR'),
        sw('#d9433a', 'dymek: poważne'), sw('#f0b429', 'dymek: ostrzeżenie'), sw('#6b8fb5', 'dymek: informacja')),
      h('h3', null, 'Sterowanie kamerą'),
      h('label', { class: 'lg-check' },
        h('input', { type: 'checkbox', checked: this.app.input.invert.h, onchange: (e: Event) => { this.app.input.setInvert('h', (e.target as HTMLInputElement).checked); } }),
        ' Odwróć obrót w poziomie'),
      h('label', { class: 'lg-check' },
        h('input', { type: 'checkbox', checked: this.app.input.invert.v, onchange: (e: Event) => { this.app.input.setInvert('v', (e.target as HTMLInputElement).checked); } }),
        ' Odwróć obrót w pionie'),
      h('label', { class: 'lg-check' },
        h('input', { type: 'checkbox', checked: this.app.input.panInvert.h, onchange: (e: Event) => { this.app.input.setPanInvert('h', (e.target as HTMLInputElement).checked); } }),
        ' Odwróć przesuwanie w poziomie'),
      h('label', { class: 'lg-check' },
        h('input', { type: 'checkbox', checked: this.app.input.panInvert.v, onchange: (e: Event) => { this.app.input.setPanInvert('v', (e.target as HTMLInputElement).checked); } }),
        ' Odwróć przesuwanie w pionie'),
      h('ul', { class: 'keys' },
        h('li', null, h('kbd', null, 'lewy'), ' obrót, ', h('kbd', null, 'prawy'), '/', h('kbd', null, 'Shift'), ' przesuwanie, ', h('kbd', null, 'kółko'), ' zoom do kursora'),
        h('li', null, h('kbd', null, 'W A S D'), '/strzałki przesuwanie, ', h('kbd', null, 'Q E'), ' obrót, ', h('kbd', null, 'R F'), ' pochylenie, ', h('kbd', null, '+ −'), ' zoom'),
        h('li', null, h('kbd', null, 'Home'), ' cała kraina, ', h('kbd', null, 'Esc'), ' odznacz, ', h('kbd', null, '/'), ' szukaj, podwójne kliknięcie: przelot'),
        h('li', null, 'Dotyk: jeden palec obrót, dwa palce przesuwanie i szczypanie'),
        h('li', null, 'Tura: ', h('kbd', null, 'N'), '/', h('kbd', null, 'P'), ' następny/poprzedni, ', h('kbd', null, '1'), ' ekipa, ', h('kbd', null, '2'), ' remont, ', h('kbd', null, '3'), ' przyjmij, ', h('kbd', null, '0'), ' cofnij, ', h('kbd', null, 'Spacja'), ' auto')));
  }
}
