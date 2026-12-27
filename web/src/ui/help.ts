// First-run help: nine lines on how to read the map and the six most useful keys. Shown once by itself, then on "?"
// (key or the small button in the corner).
import type { App } from '../app/app';
import { h } from './dom';
import { icon } from './icons';

const SEEN = 'codecity:help-seen';

const LINES: [string, string][] = [
  ['Wyspa z miastem', 'to komponent, osiedla to katalogi, budynek to plik: kształt mówi o roli pliku, wielkość o jego rozmiarze.'],
  ['Rzeka i mosty', 'dzielą front od backendu: most to kontrakt API (budka celna to brama), pomost to API, którego nikt nie woła, prom to import między wyspami.'],
  ['Kolor osiedla', 'to jego stan: czerwony ośmiokąt krytyczne, pomarańczowy trójkąt złe, kropka do obserwacji. Reszta jest spokojna.'],
  ['Pasma na drogach', 'to zależności między osiedlami: strzałki w kierunku importu, czerwone i bursztynowe to podejrzana architektura.'],
  ['Złoty znak „?”', 'to decyzja, która czeka na Ciebie; rusztowania to otwarte PR-y. W turze PR-a: niebieski zmieniony, zielony nowy, czerwony usunięty, żółty przeniesiony; tura zaczyna od całego PR naraz („Cały PR”, klawisz C).'],
  ['Obchód', 'prowadzi Cię po kilku miejscach, które dziś potrzebują człowieka. Oceń każde: tak obchód uczy się, co jest szumem.'],
  ['Pieczęć i szlaban', 'na paśmie to Twoje decyzje planu: dopuszczony kierunek uspokaja się, zakazany zostaje czerwony, dopóki istnieje.'],
  ['Kopalnia, kamieniołom, przystań', 'to zasoby: baza danych, pliki, system zewnętrzny. Zaznacz, żeby zobaczyć, kto z nich korzysta; czerwony tor to dostęp na skróty.'],
  ['Przenieś', 'na karcie osiedla: przestaw je ręką w nowe miejsce na wyspie; zielony obrys znaczy, że można.'],
];
const TOUCH: [string, string][] = [
  ['Jeden palec', 'przesuwa mapę'], ['Dwa palce', 'rozsunięcie przybliża, przesunięcie obraca i pochyla, skręt obraca'], ['Stuknięcie', 'wybiera budynek, osiedle albo znak'],
  ['Obchód', 'przycisk na dole: przystanek po przystanku'], ['Na karcie obchodu', 'przesuń w lewo: dalej, w prawo: wstecz'], ['⋯', 'menu: soczewka, PR-y, macierz, kronika'],
];
const KEYS: [string, string][] = [
  ['O', 'obchód'], ['G', 'lista „Gdzie patrzeć”'], ['M', 'macierz zależności'], ['K', 'kronika tygodni'], ['1–9', 'osiedla z rankingu'], ['/', 'szukaj'],
];

export class HelpOverlay {
  el: HTMLElement;
  button: HTMLButtonElement;

  private keysTitle: HTMLElement;
  private keys: HTMLElement;
  private legendLink: HTMLElement;

  constructor(root: HTMLElement, private app: App) {
    this.keysTitle = h('h3', null, 'Najważniejsze klawisze');
    this.keys = h('ul', { class: 'help-keys' });
    this.legendLink = h('button', { class: 'link', type: 'button', onclick: () => { this.hide(); app.hud.toggleLegend(); } }, 'Pełna legenda i wszystkie klawisze (L)');
    this.button = h('button', { class: 'btn view help-btn', type: 'button', title: 'Jak czytać mapę (?)', 'aria-label': 'Pomoc: jak czytać mapę', onclick: () => this.toggle() }, '?');
    this.el = h('div', { class: 'help-back', hidden: true, onclick: (e: Event) => { if (e.target === this.el) this.hide(); } },
      h('div', { class: 'help', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'help-h' },
        h('div', { class: 'm-head' }, h('h2', { id: 'help-h' }, 'Jak czytać Code City'),
          h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Zamknij', title: 'Zamknij (Esc)', html: icon('close'), onclick: () => this.hide() })),
        h('ol', { class: 'help-lines' }, ...LINES.map(([b, t]) => h('li', null, h('b', null, b + ' '), t))),
        this.keysTitle, this.keys,
        h('div', { class: 'help-foot' }, this.legendLink,
          h('button', { class: 'btn primary', type: 'button', onclick: () => this.hide() }, 'Rozumiem'))));
    root.append(this.el);
    document.addEventListener('keydown', (e) => { if (!this.el.hidden && e.key === 'Escape') { e.stopImmediatePropagation(); this.hide(); } }, true);
  }

  get shown(): boolean { return !this.el.hidden; }

  /** Seen once already in this browser. */
  get seen(): boolean {
    try { return localStorage.getItem(SEEN) === '1'; } catch { return true; }
  }

  /**
   * Once per browser, the first time a map is on screen. Not on phones and tablets: a full-screen text is a poor first
   * look there, so the walk's invitation offers "Jak czytać mapę?" instead.
   */
  firstRun(): void {
    if (!this.seen && !this.app.compact) this.show();
  }

  toggle(): void { if (this.el.hidden) this.show(); else this.hide(); }
  show(): void {
    // a touch screen gets the gestures instead of the keys
    const touch = this.app.compact || matchMedia?.('(pointer: coarse)').matches;
    this.keysTitle.textContent = touch ? 'Na ekranie dotykowym' : 'Najważniejsze klawisze';
    this.keys.className = 'help-keys' + (touch ? ' touch' : '');
    this.keys.replaceChildren(...(touch ? TOUCH.map(([k, t]) => h('li', null, h('b', null, k), ' ', t)) : KEYS.map(([k, t]) => h('li', null, h('kbd', null, k), ' ', t))));
    this.legendLink.textContent = touch ? 'Pełna legenda' : 'Pełna legenda i wszystkie klawisze (L)';
    this.el.hidden = false;
    this.el.querySelector<HTMLElement>('.btn.primary')?.focus();
  }
  hide(): void {
    this.el.hidden = true;
    try { localStorage.setItem(SEEN, '1'); } catch { /* private mode */ }
    this.app.where.render(true);
  }
}
