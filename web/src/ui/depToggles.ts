// The dependency filter of the top bar: which streets of the selected building or estate are drawn. One icon toggle
// per direction, each on or off as a whole; phones have the same switches in the "⋯" menu.
import type { App } from '../app/app';
import { h } from './dom';
import { toCss } from '../logic/lens';
import { STREET_COL } from '../scene/streets';
import type { DepGroup } from '../logic/deps';

export const DEP_TOGGLE: Record<DepGroup, { label: string; title: string }> = {
  out: { label: 'Zależy od', title: 'od czego zależy zaznaczony budynek lub osiedle: strzałki biegną od niego' },
  in: { label: 'Używają go', title: 'kto zależy od zaznaczonego budynku lub osiedla: strzałki biegną do niego' },
  impl: { label: 'Implementacje', title: 'interfejsy i klasy, które je implementują (pusty grot)' },
  internal: { label: 'Wewnątrz osiedla', title: 'importy między plikami zaznaczonego osiedla (cienka szara linia)' },
};

/** The look of a group on the map: a short run of chevrons in its colour (`both`: dependencies in both directions). */
export function depSwatch(app: App, id: DepGroup | 'both'): HTMLElement {
  const c = id === 'impl' ? null : id === 'internal' ? STREET_COL.internal : id === 'both' ? app.theme.mutual : app.theme.street[id === 'out' ? 0 : 1];
  return h('span', { class: 'dep-sw dep-sw-' + id, 'aria-hidden': 'true', style: c === null ? null : `--c:${toCss(c)}` });
}

export function depToggle(app: App, id: DepGroup, cls: string, short?: string): HTMLButtonElement {
  const t = DEP_TOGGLE[id], on = app.depShow[id];
  return h('button', { class: `${cls} dep-t dep-t-${id}`, type: 'button', 'aria-pressed': String(on), 'aria-label': t.label, title: `${t.label}: ${t.title}. Kliknij, żeby ${on ? 'ukryć' : 'pokazać'}.`,
    onclick: () => app.setDepShown(id, !app.depShow[id]) }, depSwatch(app, id), h('span', { class: 'dep-t-l' }, short ?? t.label));
}

export class DepToggles {
  el = h('div', { class: 'dep-toggles', role: 'group', 'aria-label': 'Zależności na mapie' });
  private sig = '';
  constructor(private app: App) {}

  render(): void {
    const app = this.app;
    this.el.hidden = !app.world || app.shown !== 'plan';
    const sig = JSON.stringify(app.depShow) + app.theme.name;
    if (sig === this.sig) return;
    this.sig = sig;
    // the buttons are drawn again: keep the keyboard on the same one
    const at = [...this.el.children].indexOf(document.activeElement as Element);
    this.el.replaceChildren(...(['out', 'in', 'impl'] as const).map((id) => depToggle(app, id, 'btn')));
    if (at >= 0) (this.el.children[at] as HTMLElement).focus({ preventScroll: true });
  }
}
