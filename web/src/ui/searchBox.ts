// Search box: finds buildings, estates, gates, endpoints and data shapes and flies to them.
import type { App } from '../app/app';
import { search, typeLabel, type SearchHit } from '../logic/search';
import { h } from './dom';
import type { SelType } from '../app/state';
import { escStack } from '../logic/escape';

const SEL_OF: Record<SearchHit['type'], SelType> = { building: 'b', area: 'a', gate: 'g', endpoint: 'ep', shape: 'sh', resource: 'rs' };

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
      type: 'search', class: 'search-in', placeholder: 'Szukaj: plik, osiedle, endpoint, ładunek…  ( / )', 'aria-label': 'Szukaj na mapie',
      autocomplete: 'off', role: 'combobox', 'aria-expanded': 'false', 'aria-controls': 'search-list',
      oninput: () => this.run(), onkeydown: (e: Event) => this.key(e as KeyboardEvent),
      // while the field has the focus it is the top of the Escape stack: Esc gives the search up
      onfocus: () => { this.run(); this.unEsc(); this.unEsc = escStack.push('search', () => { this.close(); this.input.blur(); this.onDone(); }); },
      onblur: () => { this.unEsc(); this.unEsc = () => {}; },
    });
    this.list = h('ul', { class: 'search-list', id: 'search-list', role: 'listbox', hidden: true });
    this.el = h('div', { class: 'search' }, this.input, this.list);
    document.addEventListener('pointerdown', (e) => { if (!this.el.contains(e.target as Node)) this.close(); });
  }

  focus(): void { this.input.focus(); this.input.select(); }

  private run(): void {
    this.hits = search(this.app.searchIndex, this.input.value, 10);
    this.active = 0;
    this.renderList();
  }

  private renderList(): void {
    const q = this.input.value.trim();
    this.list.replaceChildren(...(this.hits.length ? this.hits.map((hit, i) => h('li', {
      class: 'hit' + (i === this.active ? ' on' : ''), role: 'option', 'aria-selected': String(i === this.active),
      onpointerdown: (e: Event) => { e.preventDefault(); this.choose(hit); },
    }, h('span', { class: 'hit-type t-' + hit.type }, typeLabel(hit.type)), h('span', { class: 'hit-label' }, hit.label), h('span', { class: 'hit-sub' }, hit.sub)))
      : q ? [h('li', { class: 'hit none' }, 'Nic nie znaleziono.')] : []));
    const open = this.list.children.length > 0;
    this.list.hidden = !open;
    this.input.setAttribute('aria-expanded', String(open));
  }

  private key(e: KeyboardEvent): void {
    if (e.key === 'ArrowDown') { e.preventDefault(); this.active = Math.min(this.hits.length - 1, this.active + 1); this.renderList(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); this.active = Math.max(0, this.active - 1); this.renderList(); }
    else if (e.key === 'Enter') { e.preventDefault(); const hit = this.hits[this.active]; if (hit) this.choose(hit); }
  }

  private choose(hit: SearchHit): void {
    this.close();
    this.input.blur();
    this.onDone();
    this.app.select({ t: SEL_OF[hit.type], id: hit.id });
  }

  private close(): void { this.list.hidden = true; this.input.setAttribute('aria-expanded', 'false'); }
}
