// The context bar: the one thing that floats over the map while a view takes it over (a process, a PR, the
// chronicle). Always in the same place (top of the map, centred; on phones full width under the top bar): "← Mapa"
// first, the back step when there is one, what is shown in plain words, then a few controls of the view. The content
// comes from the view's hooks (app/nav.ts `BarContent`); the bar itself knows no view.
import type { App } from '../app/app';
import { h } from './dom';
import { icon } from './icons';

export class ContextBar {
  el: HTMLElement;

  constructor(root: HTMLElement, private app: App) {
    this.el = h('section', { class: 'ctxbar', hidden: true, 'aria-label': 'Widok na mapie' });
    root.append(this.el);
  }

  render(): void {
    const nav = this.app.nav, c = this.app.world && !this.app.prefab.open ? nav.bar() : null;
    this.el.hidden = !c;
    document.body.classList.toggle('in-view', !!c);
    document.body.dataset.view = c ? nav.top?.kind ?? '' : '';
    if (!c) return;
    // keep the focus on a control that survives the redraw (a keyboard user stays where he was)
    const focusKey = (document.activeElement as HTMLElement | null)?.closest?.('.ctxbar') ? (document.activeElement as HTMLElement).dataset.k ?? null : null;
    const home = h('button', { class: 'btn cb-home', type: 'button', 'data-k': 'home', title: 'Wróć do mapy (Esc)', 'aria-label': 'Wróć do mapy',
      onclick: () => nav.home() }, h('span', { class: 'ico-wrap', html: icon('back') }), 'Mapa');
    const step = nav.backStep();
    const back = step ? h('button', { class: 'btn cb-back', type: 'button', 'data-k': 'back', title: `Wróć: ${step.label}`, onclick: step.run }, '‹ ' + step.label) : null;
    const show = nav.canShow ? h('button', { class: 'icon-btn cb-show', type: 'button', 'data-k': 'show', title: 'Pokaż na mapie: przesuń kamerę na całość', 'aria-label': 'Pokaż na mapie', onclick: () => nav.showAll(), html: icon('target') }) : null;
    const controls = [...(c.controls ?? []), show].filter((x): x is Node => !!x);
    this.el.replaceChildren(home, back ?? '',
      h('div', { class: 'cb-what', title: `${c.label}: ${c.text}` }, h('b', { class: 'cb-label' }, c.label), h('span', { class: 'cb-text' }, c.text)),
      controls.length ? h('div', { class: 'cb-ctrls' }, ...controls) : '');
    if (focusKey) this.el.querySelector<HTMLElement>(`[data-k="${focusKey}"]`)?.focus();
  }
}
