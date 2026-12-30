// "⋯" in the top bar. On wide screens it holds the rarely used tools (rescan with the scan time, matrix, chronicle);
// on phones and tablets also everything the wide bar and corner show as buttons (the layers, building colours, pull
// requests, legend, camera, help), as one list of large rows. A tap outside closes it.
import type { App } from '../app/app';
import { h } from './dom';
import { icon } from './icons';
import { trackPopover } from './popovers';
import { INSIGHT_LENSES, LENSES, type Lens } from '../logic/lens';
import { DEP_GROUPS } from '../logic/deps';
import { DEP_TOGGLE } from './depToggles';
import { LAYER_INFO, LAYER_ORDER, offeredLenses } from '../logic/mapLayers';

export class MoreMenu {
  button: HTMLButtonElement;
  el: HTMLElement;
  private untrack: (() => void) | null = null;

  constructor(private app: App, private info: () => { scan: string; notice: string | null }) {
    this.button = h('button', { class: 'icon-btn more-btn', type: 'button', 'aria-label': 'Więcej', title: 'Więcej', 'aria-haspopup': 'menu', 'aria-expanded': 'false',
      html: icon('more'), onclick: () => this.toggle() });
    this.el = h('div', { class: 'more-menu', hidden: true, role: 'menu', 'aria-label': 'Więcej' });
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
  private hide(): void { this.untrack = null; this.el.hidden = true; this.button.setAttribute('aria-expanded', 'false'); }

  /** Run a row's action with the menu closed first (the action may open a sheet or a dialog). */
  private act(f: () => void): () => void { return () => { this.close(); f(); }; }

  render(): void {
    const app = this.app, inf = this.info();
    const row = (ico: string, label: string, f: () => void, extra: { sub?: string; pressed?: boolean; disabled?: boolean; cls?: string } = {}) =>
      h('button', { class: 'mm-row' + (extra.cls ? ' ' + extra.cls : ''), type: 'button', role: extra.pressed === undefined ? 'menuitem' : 'menuitemcheckbox',
        'aria-checked': extra.pressed === undefined ? undefined : String(extra.pressed), disabled: extra.disabled, onclick: this.act(f) },
      h('span', { class: 'ico-wrap', html: icon(ico) }), h('span', { class: 'mm-l' }, label, extra.sub ? h('span', { class: 'mm-sub' }, extra.sub) : null),
      extra.pressed !== undefined ? h('span', { class: 'mm-state' }, extra.pressed ? 'wł.' : 'wył.') : null);
    const lenses = offeredLenses(INSIGHT_LENSES, LENSES, app.insights.available, app.layers);
    const lens = h('select', { class: 'sel mm-lens', 'aria-label': 'Kolory budynków', onchange: (e: Event) => { app.setLens((e.target as HTMLSelectElement).value as Lens); this.close(); } },
      ...lenses.map((l) => h('option', { value: l.id, selected: l.id === app.lens }, l.label)));
    const canRescan = !app.fixtureMode && !!app.source.rescan;
    this.el.replaceChildren(...[
      // the layers, all off by default (the clean map); "Między osiedlami" only inside "Zależności"
      ...LAYER_ORDER.filter((l) => l !== 'deps' || app.shown === 'plan').map((l) =>
        row(LAYER_INFO[l].icon, LAYER_INFO[l].label, () => app.setLayer(l, !app.layers[l]), { pressed: app.layers[l], cls: 'mm-compact' })),
      app.layers.deps && app.world?.flows.length && app.shown === 'plan' ? row('flow', 'Między osiedlami', () => { app.layers.flows = !app.layers.flows; app.sync(); }, { pressed: app.layers.flows, cls: 'mm-compact mm-sub-row' }) : null,
      h('label', { class: 'mm-row mm-lens-row mm-compact' }, h('span', { class: 'ico-wrap', html: icon('lens') }), h('span', { class: 'mm-l' }, 'Kolory budynków'), lens),
      ...(app.shown === 'plan' ? DEP_GROUPS.map((g) => row('street', DEP_TOGGLE[g.id].label, () => app.setDepShown(g.id, !app.depShow[g.id]), { pressed: app.depShow[g.id], cls: 'mm-compact' })) : []),
      // the two lists of the left column (on phones a sheet from the bottom)
      app.usecases.available ? row('flow', 'Procesy', () => app.usecases.toggle(), { pressed: app.side.is('uc'), sub: 'jak ekrany, API i zadania przechodzą przez kod', cls: 'mm-compact' }) : null,
      row('pr', 'Pull requesty', () => app.togglePrList(), { pressed: app.side.is('pr'), cls: 'mm-compact' }),
      app.source.orders ? row('site', 'Zlecenia', () => app.orders.toggle(), { pressed: app.side.is('orders'), sub: app.orders.unseen.length ? `do sprawdzenia: ${app.orders.unseen.length}` : undefined, cls: 'mm-compact' }) : null,
      canRescan ? row('rescan', app.rescanning ? 'Przeliczam…' : 'Przelicz mapę', () => void app.rescan(), { sub: inf.scan || undefined, disabled: app.rescanning }) : null,
      app.whatsnew.available ? row('repeat', 'Co się zmieniło', () => app.whatsnew.open(), { sub: 'przeniesienia, nowe klasy i zależności' }) : null,
      row('grid', 'Macierz zależności', () => app.matrix.toggle()),
      app.source.chronicle ? row('chronicle', 'Kronika tygodni', () => void app.chronicle.toggle()) : null,
      h('hr', { class: 'mm-sep mm-compact' }),
      row('legend', 'Legenda', () => app.hud.toggleLegend(), { cls: 'mm-compact' }),
      row('settings', 'Sterowanie kamerą', () => app.hud.controls.toggle(), { cls: 'mm-compact' }),
      row('help', 'Pomoc: jak czytać mapę', () => app.help.show(), { cls: 'mm-compact' }),
      // prod mode: on phones the corner is hidden, the switch lives here (ui/prodMode.ts)
      row('alert', app.prod.on ? 'Tryb prod: włączony' : 'Tryb prod', () => void app.prod.toggle(!app.prod.on),
        { pressed: app.prod.on, disabled: !app.prod.available.enabled && !app.prod.on, sub: app.prod.on ? 'akcje idą do Friday · historia: czerwona etykieta u góry' : app.prod.available.enabled ? 'akcje wykona Friday' : app.prod.available.tip, cls: 'mm-compact' }),
      inf.notice ? h('p', { class: 'mm-notice' }, inf.notice) : null].filter((x): x is NonNullable<typeof x> => !!x));
  }
}
