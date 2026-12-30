// The "Plan | Ruch" switch: two maps of the same roads. One in the top bar on wide screens, one floating at the bottom
// left on phones (within reach of a thumb). While a PR is open the plan is forced: the switch shows it and explains why.
import type { App } from '../app/app';
import { h } from './dom';
import { MODES, MODE_INFO, type MapMode } from '../logic/mode';

export class ModeSwitch {
  el: HTMLElement;
  private btns: Record<MapMode, HTMLButtonElement>;

  constructor(private app: App, cls: string) {
    this.btns = Object.fromEntries(MODES.map((m) => [m, h('button', { class: 'seg-btn', type: 'button', 'data-mode': m, title: MODE_INFO[m].title,
      onclick: () => app.setMode(m) }, MODE_INFO[m].label)])) as Record<MapMode, HTMLButtonElement>;
    this.el = h('div', { class: 'mode-switch ' + cls, role: 'group', 'aria-label': 'Mapa: plan albo ruch' }, ...MODES.map((m) => this.btns[m]));
  }

  render(): void {
    const app = this.app, shown = app.shown, turn = !!app.turnCtl.turn;
    for (const m of MODES) {
      const b = this.btns[m];
      b.setAttribute('aria-pressed', String(m === shown));
      b.classList.toggle('on', m === shown);
      b.disabled = turn && m === 'ruch';
      b.title = turn && m === 'ruch' ? 'PR pokazuje się na planie; ruch po powrocie do mapy' : MODE_INFO[m].title;
    }
    this.el.hidden = !app.world;
  }
}
