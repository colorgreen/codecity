// The "Plan | Ruch" switch: two maps of the same roads. One in the top bar on wide screens, one floating at the bottom
// left on phones (within reach of a thumb). In a turn the plan is forced: the switch shows it and explains why.
import type { App } from '../app/app';
import { h } from './dom';
import { MODES, MODE_INFO, type MapMode } from '../logic/mode';

export class ModeSwitch {
  el: HTMLElement;
  private btns: Record<MapMode, HTMLButtonElement>;
  /** "Procesy": the business processes traced from the code, drawn on either map */
  private uc: HTMLButtonElement;

  constructor(private app: App, cls: string) {
    this.btns = Object.fromEntries(MODES.map((m) => [m, h('button', { class: 'seg-btn', type: 'button', 'data-mode': m, title: MODE_INFO[m].title,
      onclick: () => app.setMode(m) }, MODE_INFO[m].label)])) as Record<MapMode, HTMLButtonElement>;
    this.uc = h('button', { class: 'seg-btn uc-btn', type: 'button', title: 'Procesy: jak ekrany, API, zadania i polecenia przechodzą przez kod', onclick: () => app.usecases.toggle() }, 'Procesy');
    this.el = h('div', { class: 'mode-switch ' + cls, role: 'group', 'aria-label': 'Mapa: plan albo ruch' }, ...MODES.map((m) => this.btns[m]), this.uc);
  }

  render(): void {
    const app = this.app, shown = app.shown, turn = !!app.turnCtl.turn;
    for (const m of MODES) {
      const b = this.btns[m];
      b.setAttribute('aria-pressed', String(m === shown));
      b.classList.toggle('on', m === shown);
      b.disabled = turn && m === 'ruch';
      b.title = turn && m === 'ruch' ? 'Zmiana (PR) pokazuje się na planie; ruch po jej zamknięciu' : MODE_INFO[m].title;
    }
    const ucOn = app.usecases.open && !turn;
    this.uc.hidden = !app.usecases.available;
    this.uc.disabled = turn;
    this.uc.setAttribute('aria-pressed', String(ucOn));
    this.uc.classList.toggle('on', ucOn);
    this.el.hidden = !app.world;
  }
}
