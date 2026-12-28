// "Sterowanie": a small popover next to the view presets with the four camera direction toggles, what each drag
// does right now, and "Przywróć domyślne". Toggles apply at once to the live controller and persist; touch ignores them.
import type { App } from '../app/app';
import { h } from './dom';
import { FLIP_AXES, describeAxis, type FlipAxis } from '../camera/prefs';
import { trackPopover } from './popovers';
import { ABS_STYLE_INFO, ABS_STYLE_SETTINGS, type AbsStyleSetting } from '../logic/abstractions';

const LABEL: Record<FlipAxis, string> = {
  rotH: 'Odwróć obrót w poziomie', rotV: 'Odwróć obrót w pionie',
  panH: 'Odwróć przesuwanie w poziomie', panV: 'Odwróć przesuwanie w pionie',
};
const GROUP: Record<FlipAxis, string> = { rotH: 'Obrót (lewy przycisk)', rotV: '', panH: 'Przesuwanie (prawy przycisk lub Shift)', panV: '' };

export class CameraSettings {
  button: HTMLButtonElement;
  el: HTMLElement;
  private untrack: (() => void) | null = null;

  constructor(private app: App) {
    this.button = h('button', { class: 'btn view ctl-btn', type: 'button', 'aria-expanded': 'false', 'aria-haspopup': 'dialog',
      title: 'Kierunki obrotu i przesuwania kamery', onclick: () => this.toggle() }, 'Sterowanie');
    this.el = h('div', { class: 'popover ctl-pop', hidden: true, role: 'dialog', 'aria-label': 'Sterowanie kamerą' });
  }

  get open(): boolean { return !this.el.hidden; }

  toggle(): void { if (this.open) this.close(); else this.show(); }

  show(): void {
    this.render();
    this.el.hidden = false;
    this.button.setAttribute('aria-expanded', 'true');
    this.untrack = trackPopover(this.el, this.button, () => this.hide());
  }

  close(): void { this.untrack?.(); this.hide(); }

  private hide(): void {
    this.untrack = null;
    this.el.hidden = true;
    this.button.setAttribute('aria-expanded', 'false');
  }

  render(): void {
    const input = this.app.input;
    const rows: HTMLElement[] = [];
    FLIP_AXES.forEach((a) => {
      const box = h('input', { type: 'checkbox', checked: input.flips[a], 'data-axis': a,
        onchange: (e: Event) => { input.setFlip(a, (e.target as HTMLInputElement).checked); this.render(); } });
      if (GROUP[a]) rows.push(h('h4', null, GROUP[a]));
      rows.push(h('label', { class: 'ctl-row' }, box, h('span', null, h('b', null, LABEL[a]), h('span', { class: 'muted ctl-now', 'data-now': a }, 'Przeciągnięcie ' + describeAxis(a, input.flips)))));
    });
    // how the abstractions are drawn: three styles to compare, or each by its role
    const abs = this.app.absStyle;
    const sel = h('select', { 'aria-label': 'Abstrakcje', 'data-abs-style': '',
      onchange: (e: Event) => { this.app.setAbsStyle((e.target as HTMLSelectElement).value as AbsStyleSetting); this.render(); } },
      ...ABS_STYLE_SETTINGS.map((o) => h('option', { value: o.id, selected: o.id === abs }, o.label)));
    rows.push(h('h4', null, 'Mapa'), h('label', { class: 'ctl-select' }, h('b', null, 'Abstrakcje'), sel),
      h('p', { class: 'muted small' }, abs === 'auto' ? 'Port jako brama, strategia jako krzyż targowy, klasa bazowa jako szkic.' : `Wszystkie abstrakcje: ${ABS_STYLE_INFO[abs].what}.`));
    const any = FLIP_AXES.some((a) => input.flips[a]);
    this.el.replaceChildren(
      h('div', { class: 'pop-head' }, h('h3', null, 'Sterowanie kamerą'),
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Zamknij', title: 'Zamknij (Esc)', onclick: () => this.close() }, '×')),
      ...rows,
      h('div', { class: 'row-btns' },
        h('button', { class: 'btn small', type: 'button', disabled: !any, onclick: () => { input.resetFlips(); this.render(); } }, 'Przywróć domyślne'),
        h('span', { class: 'muted small' }, 'Zmiana działa od razu i zostaje zapamiętana.')),
      h('p', { class: 'muted small' }, 'Kółko: zoom do kursora. Klawisze: W A S D przesuwanie, Q E obrót, R F pochylenie.'),
      h('p', { class: 'muted small' }, 'Przełączniki dotyczą myszy i klawiatury. Dotyk działa jak w mapach: jeden palec przesuwa, dwa palce przybliżają, obracają i pochylają.'));
  }
}
