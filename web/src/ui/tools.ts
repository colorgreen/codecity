// The map tools, bottom left like in a city builder: views with the compass and the small windows (camera, legend, help,
// prod mode). The lenses and layers have a bar of their own at the bottom of the map (ui/lensBar.ts). Phones keep only
// the compass and the views on the map; the rest is in "⋯".
import type { App } from '../app/app';
import { h } from './dom';
import { icon } from './icons';

export class MapTools {
  el: HTMLElement;
  private needle = h('span', { class: 'needle', html: icon('compass') });

  constructor(private app: App, windows: HTMLElement[]) {
    const view = (label: string, title: string, short: string, f: () => void) => h('button', { class: 'btn view', type: 'button', title, 'aria-label': title, onclick: f },
      h('span', { class: 'v-long' }, label), h('span', { class: 'v-short', 'aria-hidden': 'true' }, short));
    this.el = h('div', { class: 'corner', 'aria-label': 'Narzędzia mapy' },
      h('button', { class: 'compass', type: 'button', title: 'Obróć na północ', 'aria-label': 'Kompas: obróć na północ', onclick: () => app.preset('north') }, this.needle, h('span', { class: 'n' }, 'N')),
      h('nav', { class: 'views', 'aria-label': 'Widoki' },
        view('Cała kraina', 'Cała kraina (Home)', '⌂', () => app.preset('land')), view('Z góry', 'Widok z góry', '▦', () => app.preset('plan')),
        view('Izometria', 'Widok izometryczny', '◇', () => app.preset('iso')), view('Z ulicy', 'Widok z poziomu ulicy', '⛯', () => app.preset('street'))),
      h('div', { class: 'corner-row' }, ...windows));
  }

  updateCompass(): void {
    const st = this.app.stage, c = st.rig.cur;
    const a = st.project(c.tx, 0, c.tz), b = st.project(c.tx, 0, c.tz - 10);
    this.needle.style.transform = `rotate(${Math.atan2(b.sx - a.sx, -(b.sy - a.sy))}rad)`;
  }
}
