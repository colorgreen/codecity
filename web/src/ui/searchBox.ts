// Search box: finds files, classes, functions, estates, gates, endpoints, data shapes, resources, abstractions and use
// cases, and flies the camera to the one picked.
import type { App } from '../app/app';
import { pickIntent, searchIn, typeLabel, type SearchHit } from '../logic/search';
import { h } from './dom';
import { escStack } from '../logic/escape';

const LIMIT = 15;

export class SearchBox {
  el: HTMLElement;
  private input: HTMLInputElement;
  private list: HTMLUListElement;
  private hits: SearchHit[] = [];
  private unEsc: () => void = () => {};
  private active = 0;
  /** a hit was chosen or the search was given up (phones fold the field away) */
  onDone: () => void = () => {};

  constructor(private app: App) {
    this.input = h('input', {
      type: 'search', class: 'search-in', placeholder: 'Szukaj: plik, klasa, funkcja, osiedle, endpoint…  ( / )', 'aria-label': 'Szukaj na mapie',
      autocomplete: 'off', role: 'combobox', 'aria-expanded': 'false', 'aria-controls': 'search-list', 'aria-autocomplete': 'list',
      oninput: () => this.run(), onkeydown: (e: Event) => this.key(e as KeyboardEvent),
      // while the field has the focus it is the top of the Escape stack: Esc gives the search up
      onfocus: () => {
        this.run(); this.unEsc(); this.unEsc = escStack.push('search', () => { this.close(); this.input.blur(); this.onDone(); });
        // classes, functions and processes come on the first focus; the list is redone when they are there
        const more = this.app.searchExtras.ensure();
        if (this.app.searchExtras.loading) this.renderList();
        void more.then(() => { if (document.activeElement === this.input) this.run(); });
      },
      onblur: () => { this.unEsc(); this.unEsc = () => {}; },
    });
    this.list = h('ul', { class: 'search-list', id: 'search-list', role: 'listbox', hidden: true });
    this.el = h('div', { class: 'search' }, this.input, this.list);
    document.addEventListener('pointerdown', (e) => { if (!this.el.contains(e.target as Node)) this.close(); });
  }

  focus(): void { this.input.focus(); this.input.select(); }

  private run(): void {
    this.hits = searchIn([this.app.searchIndex, ...this.app.searchExtras.lists()], this.input.value, LIMIT);
    this.active = 0;
    this.renderList();
  }

  private renderList(): void {
    const q = this.input.value.trim();
    const loading = this.app.searchExtras.loading && q ? [h('li', { class: 'hit none' }, 'Wczytuję klasy i funkcje…')] : [];
    this.list.replaceChildren(...(this.hits.length ? this.hits.map((hit, i) => h('li', {
      class: 'hit' + (i === this.active ? ' on' : ''), role: 'option', id: 'search-hit-' + i, 'aria-selected': String(i === this.active),
      onpointerdown: (e: Event) => { e.preventDefault(); this.choose(hit); },
    }, h('span', { class: 'hit-type t-' + hit.type }, typeLabel(hit.type)), h('span', { class: 'hit-label' }, hit.label), h('span', { class: 'hit-sub' }, hit.sub)))
      : q && !loading.length ? [h('li', { class: 'hit none' }, 'Nic nie znaleziono.')] : []), ...loading);
    const open = this.list.children.length > 0;
    this.list.hidden = !open;
    this.input.setAttribute('aria-expanded', String(open));
    if (this.hits.length) this.input.setAttribute('aria-activedescendant', 'search-hit-' + this.active);
    else this.input.removeAttribute('aria-activedescendant');
    (this.list.children[this.active] as HTMLElement | undefined)?.scrollIntoView?.({ block: 'nearest' });
  }

  private key(e: KeyboardEvent): void {
    if (e.key === 'ArrowDown') { e.preventDefault(); this.active = Math.min(this.hits.length - 1, this.active + 1); this.renderList(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); this.active = Math.max(0, this.active - 1); this.renderList(); }
    else if (e.key === 'Enter') { e.preventDefault(); const hit = this.hits[this.active]; if (hit) this.choose(hit); }
  }

  private choose(hit: SearchHit): void {
    const app = this.app, intent = pickIntent(hit);
    this.close();
    this.input.blur();
    this.onDone();
    if (!intent) return;
    if ('usecase' in intent) { void app.usecases.select(intent.usecase); return; }
    // inside a building the map is paused: step out first, then select and fly
    if (app.prefab.open) app.prefab.exit();
    app.codeAt = intent.line && intent.sel.t === 'b' ? { buildingId: intent.sel.id, line: intent.line, name: intent.name ?? hit.label } : null;
    app.select(intent.sel, true);
  }

  private close(): void { this.list.hidden = true; this.input.setAttribute('aria-expanded', 'false'); }
}
