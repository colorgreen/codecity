// First-run help: five lines on how to read the map (the two maps first) and the most useful keys; the rest is in
// the legend. Shown once by itself, then on "?"
// (key or the small button in the corner).
import type { App } from '../app/app';
import { h } from './dom';
import { icon } from './icons';
import { RUCH_NOTE } from '../logic/mode';
import { escStack } from '../logic/escape';

const SEEN = 'codecity:help-seen';

const LINES: [string, string][] = [
  ['Plan i Ruch', 'to dwie mapy tych samych dróg (przełącznik na górze, klawisz T): plan pokazuje, kto od kogo zależy, ruch pokazuje, którędy jadą dane. ' + RUCH_NOTE],
  ['Wyspa to komponent,', 'osiedle to katalog, budynek to plik: kształt mówi o roli pliku, wielkość o rozmiarze. Rzeka dzieli front od backendu, most to API.'],
  ['Na mapie stoją tylko sprawy dla Ciebie:', 'złoty „?” to decyzja, kolorowy znak nad budową to PR z problemem (pytanie, czerwone CI, konflikt), mały niebieski to praca w toku. Jakość kodu, zależności i pracę agentów włączasz w „Warstwach”.'],
  ['Kliknij cokolwiek:', 'karta mówi, co to jest, czy coś jest nie tak i co możesz zrobić. Na budynku każdą uwagę poprawiasz, zgłaszasz jako issue albo ignorujesz.'],
  ['Zapytaj', 'na każdej karcie (klawisz Q) otwiera rozmowę o tym miejscu: Friday sprawdza odpowiedź w plikach.'],
  ['Pasek na dole', 'to soczewki: jak pokolorować budynki i co jeszcze pokazać na mapie. Dzwonek na górze trzyma ostatnie powiadomienia.'],
  ['Pull requesty i Procesy', 'to listy po lewej. PR zaznacza na niebiesko wszystkie zmienione pliki i strzałki ich zależności, więc widać, jak szeroko sięga. Kamera się przy tym nie rusza; dojazd to „Pokaż na mapie”.'],
  ['← Mapa', 'na pasku u góry (albo Esc, albo „Wstecz” przeglądarki) wraca z procesu, PR-a i kroniki do mapy.'],
];
const TOUCH: [string, string][] = [
  ['Plan | Ruch', 'przełącznik w lewym dolnym rogu'], ['Jeden palec', 'przesuwa mapę'], ['Dwa palce', 'rozsunięcie przybliża, przesunięcie obraca i pochyla, skręt obraca'], ['Stuknięcie', 'wybiera budynek, osiedle, znak albo ikonę zmiany'],
  ['⋯', 'menu: warstwy, kolory budynków, procesy, PR-y, macierz, kronika'], ['← Mapa', 'na pasku u góry wraca do mapy'],
];
const KEYS: [string, string][] = [
  ['Esc', 'zamyka okno, diff, wnętrze budynku albo kartę; w procesie, PR-ze i kronice jedno Esc wraca do mapy'],
  ['T', 'plan albo ruch'], ['G', 'lista „Gdzie patrzeć”'], ['M', 'macierz zależności'], ['K', 'kronika tygodni'], ['Q', 'zapytaj o zaznaczony element'], ['Z', 'zgłoś do Friday'], ['1–9', 'osiedla z rankingu (warstwa „Jakość kodu”)'], ['[ ]', 'poprzednia, następna zmiana PR (w karcie zmiany)'], ['/', 'szukaj'],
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
  }

  get shown(): boolean { return !this.el.hidden; }

  /** Seen once already in this browser. */
  get seen(): boolean {
    try { return localStorage.getItem(SEEN) === '1'; } catch { return true; }
  }

  /**
   * Once per browser, the first time a map is on screen. Not on phones and tablets: a full-screen text is a poor first
   * look there; the help is in "⋯".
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
    this.unEsc();
    this.unEsc = escStack.push('help', () => this.hide());
    this.el.querySelector<HTMLElement>('.btn.primary')?.focus();
  }
  private unEsc: () => void = () => {};
  hide(): void {
    this.unEsc();
    this.unEsc = () => {};
    this.el.hidden = true;
    try { localStorage.setItem(SEEN, '1'); } catch { /* private mode */ }
    this.app.where.render(true);
  }
}
