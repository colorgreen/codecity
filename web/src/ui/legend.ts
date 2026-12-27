// Legend: building colours under the current lens, estates, cargo, map symbols and keyboard help. A popover: Escape
// and a click outside close it.
import type { App } from '../app/app';
import { h } from './dom';
import { KIND_COLORS, LENS_LEGEND, RAMPS, toCss, ramp } from '../logic/lens';
import { KIND_INFO, KINDS } from '../logic/kinds';
import { COL } from '../app/sceneSync';
import { kindThumbnails } from '../scene/thumbs';
import { trackPopover } from './popovers';
import { FLOW_COL } from '../logic/flows';
import { STREET_COL } from '../scene/streets';
import { LEVEL_COLORS } from '../logic/lens';
import { LEVEL_LABEL, SITE_STATUS } from '../logic/insights';
import { levelBadge } from './where';
import { icon } from './icons';
import type { AttentionLevel, SiteStatus } from '../types';
import { CHANGE_STYLE, SHOWN } from '../logic/changes';
import { LINK_COL, RESOURCE_INFO } from '../logic/resources';
import { changeDot } from './cards/common';

export class Legend {
  el: HTMLElement;
  button: HTMLButtonElement;
  private body: HTMLElement;
  private lastLens = '';

  constructor(private app: App) {
    this.button = h('button', { class: 'btn view legend-btn', type: 'button', 'aria-expanded': 'false', title: 'Legenda i skróty (L)', onclick: () => this.toggle() }, 'Legenda');
    this.body = h('div', { class: 'lg-body' });
    this.el = h('div', { class: 'legend', hidden: true, role: 'dialog', 'aria-label': 'Legenda' }, this.body);
  }

  private untrack: (() => void) | null = null;

  toggle(): void {
    if (!this.el.hidden) { this.untrack?.(); this.hide(); return; }
    this.el.hidden = false;
    this.button.setAttribute('aria-expanded', 'true');
    this.untrack = trackPopover(this.el, this.button, () => this.hide());
    this.render(true);
  }

  private hide(): void {
    this.untrack = null;
    this.el.hidden = true;
    this.button.setAttribute('aria-expanded', 'false');
  }

  render(force = false): void {
    if (this.el.hidden || (!force && this.lastLens === this.app.lens)) return;
    this.lastLens = this.app.lens;
    const sw = (c: number | string, label: string, cls = '') => h('li', null, h('span', { class: 'sw ' + cls, style: `background:${typeof c === 'number' ? toCss(c) : c}` }), label);
    const lens = this.app.lens;
    const thumbs = kindThumbnails(this.app.stage.renderer);
    const kinds = h('ul', { class: 'lg-kinds' }, ...KINDS.map((k) => h('li', { 'data-kind': k },
      thumbs.get(k) ? h('img', { class: 'lg-thumb', src: thumbs.get(k)!, alt: '', width: '36', height: '36' }) : h('span', { class: 'lg-thumb' }),
      h('span', { class: 'sw', style: `background:${toCss(KIND_COLORS[k])}` }),
      h('span', { class: 'lg-kind' }, h('b', null, KIND_INFO[k].name), h('span', { class: 'muted' }, KIND_INFO[k].role)))));
    const colours = lens === 'kind'
      ? null
      : lens === 'critical'
        ? h('ul', { class: 'lg-list' }, ...(['critical', 'bad', 'watch', 'ok'] as AttentionLevel[]).map((l) => sw(LEVEL_COLORS[l], 'osiedle: ' + LEVEL_LABEL[l])))
      : h('div', { class: 'lg-ramp' },
        h('span', { class: 'ramp', style: `background:linear-gradient(90deg,${[0, 0.5, 1].map((t) => toCss(ramp(RAMPS[lens], t))).join(',')})` }),
        h('span', { class: 'ramp-l' }, h('span', null, LENS_LEGEND[lens][0]), h('span', null, LENS_LEGEND[lens][1])));
    const owner = this.app.insights.available ? [
      h('h3', null, 'Gdzie patrzeć'),
      h('p', { class: 'muted' }, 'Jeden znacznik na osiedle w rankingu; kształt i kolor mówią, jak pilne. Dymki zapachów pojawiają się z bliska albo po zaznaczeniu osiedla. Klawisze 1–9 skaczą do osiedli z rankingu, G zwija listę.'),
      h('ul', { class: 'lg-list lg-marks' },
        h('li', null, h('span', { class: 'lg-mk dec', html: icon('ask') }), 'czeka na Ciebie (decyzja)'),
        h('li', null, levelBadge('critical', 1), 'krytyczne, z numerem w rankingu'),
        h('li', null, levelBadge('bad', 2), 'złe, z numerem'),
        h('li', null, levelBadge('watch', null), 'do obserwacji (bez numeru)'),
        ...(Object.keys(SITE_STATUS) as SiteStatus[]).map((k) => h('li', null,
          h('span', { class: 'lg-mk site', style: `--st:${SITE_STATUS[k].color}`, html: icon(SITE_STATUS[k].icon) }), 'plac budowy: ' + SITE_STATUS[k].label)),
        h('li', null, h('span', { class: 'lg-mk more' }, '+2'), 'więcej znaczników w tym miejscu')),
    ] : [];
    this.body.replaceChildren(
      ...owner,
      h('h3', null, 'Budynki'),
      h('p', { class: 'muted' }, 'Kształt budynku = rola pliku, wielkość = rozmiar pliku (wysokość niczego nie mierzy). Wyspa z miastem = komponent, osiedle = katalog, budka celna przy moście = grupa endpointów. Encje, schematy i typy nie są budynkami: jeżdżą wozami jako ładunek.'),
      ...(colours ? [colours, h('p', { class: 'muted' }, 'Soczewka barwi całe budynki; kształty nadal pokazują rolę pliku.')] : []),
      kinds,
      h('h3', null, 'Osiedla'),
      h('ul', { class: 'lg-list' },
        sw(this.app.theme.plots[0], 'dzielnica (katalog główny)'), sw(this.app.theme.plots[1], 'osiedle (podkatalog)'),
        sw(this.app.theme.plots[2], 'mini-osiedle (głębiej)'), sw(this.app.theme.paved[0], 'centrum: wspólne budynki', 'paved'),
        sw(this.app.theme.hedge, 'zielony brzeg: granica dzielnicy'), sw(this.app.theme.border, 'cienka linia: granica osiedla'),
        sw(this.app.theme.lot, 'jasna działka pod budynkiem'), sw(this.app.theme.bush, 'krzewy i drzewa: zieleń między osiedlami')),
      h('p', { class: 'muted' }, 'Osiedle możesz przestawić ręką: zaznacz je i wybierz „Przenieś”, potem kliknij (lub stuknij) nowe miejsce i „Postaw tutaj”. Zielony obrys: można, czerwony: za blisko innego osiedla, rzeki albo poza wyspą. Toast pozwala cofnąć.'),
      h('h3', null, 'Kraina'),
      h('ul', { class: 'lg-list' },
        sw(this.app.theme.ground, 'wyspa: jeden komponent (backend, frontend, infrastruktura) z plażą dookoła'),
        sw(this.app.theme.river, 'rzeka: oddziela front (jeden brzeg) od backendu (drugi brzeg)'),
        sw(this.app.theme.deck, 'most: kontrakt API, którym front woła backend; szerszy = więcej dróg; jeden most może nieść kilka bram'),
        sw(this.app.theme.deck, 'pomost: API, którego nikt na mapie nie woła (kończy się nad wodą)'),
        sw(this.app.theme.net.ferry, 'prom: przerywana linia na wodzie, import między wyspami bez mostu', 'road-w'),
        sw(this.app.theme.toll, 'budka celna: brama, wejście API na brzegu backendu')),
      h('h3', null, 'Zasoby'),
      h('p', { class: 'muted' }, 'Skąd system bierze surowce: każdy zasób wynika z integracji widocznej w kodzie. Po zaznaczeniu zasobu (albo dzielnicy) widać tory do dzielnic, które go używają: szerokość = odczyty i zapisy, strzałki = kierunek. Czerwony tor: warstwa API/UI sięga do zasobu bezpośrednio, z pominięciem logiki.'),
      h('ul', { class: 'lg-list' }, ...(Object.keys(RESOURCE_INFO) as (keyof typeof RESOURCE_INFO)[]).map((k) => h('li', null, h('b', null, RESOURCE_INFO[k].place), ': ' + RESOURCE_INFO[k].what)),
        sw(LINK_COL.plain, 'tor zasobu', 'band'), sw(LINK_COL.bypass, 'tor na skróty (bypass)', 'band')),
      h('h3', null, 'Drogi'),
      h('p', { class: 'muted' }, 'Jedna zaplanowana sieć dróg z łukami; wywołania, przepływy i ulice jeżdżą po niej. Szersza droga = więcej wywołań i importów. Z daleka widać tylko aleje, mosty i prom; uliczki i dojazdy pojawiają się z bliska.'),
      h('ul', { class: 'lg-list' },
        sw(this.app.theme.net.avenue, 'aleja: przez wyspę, w zieleni między dzielnicami, od mostów', 'road-w'), sw(this.app.theme.deck, 'most i pomost: przez rzekę', 'road-w'),
        sw(this.app.theme.net.lane, 'uliczka: wewnątrz osiedla', 'road-w'), sw(this.app.theme.net.drive, 'dojazd: do drzwi budynku', 'road-w'),
        sw(this.app.theme.roadSel, 'podświetlona droga: wywołania zaznaczonego obiektu', 'road-w')),
      h('h3', null, 'Przepływy'),
      h('p', { class: 'muted' }, 'Pasmo ze strzałkami = wszystkie importy i wywołania z jednego osiedla (lub miasta) do drugiego, prawą stroną drogi w kierunku zależności. Szerokość rośnie z liczbą. Przełącznik „Przepływy” na górnym pasku.'),
      h('ul', { class: 'lg-list' },
        sw(FLOW_COL.clean, 'czysty przepływ', 'band'),
        sw(FLOW_COL.warn, 'podejrzany: importy w obie strony albo w górę warstw', 'band'),
        sw(FLOW_COL.bad, 'zła architektura: cykl osiedli albo import między miastami z pominięciem API', 'band'),
        h('li', null, h('span', { class: 'sign sg-seal static' }, h('span', { class: 'sg-ico', html: icon('seal') })), 'pieczęć: kierunek dopuszczony przez Ciebie (pasmo spokojne)'),
        h('li', null, h('span', { class: 'sign sg-barrier static' }, h('span', { class: 'sg-ico', html: icon('barrier') })), 'szlaban: kierunek zakazany, który wciąż istnieje')),
      h('p', { class: 'muted' }, 'Z daleka czyste przepływy są cienkie i półprzezroczyste, najmniejsze znikają; podejrzane i zakazane zostają w pełnej sile. Przybliż albo zaznacz osiedle, żeby zobaczyć wszystkie.'),
      h('h3', null, 'Ładunki i ulice'),
      h('ul', { class: 'lg-list' },
        sw('#d9b45a', 'spichlerz na wozie: encja'), sw('#8fa85e', 'skrzynie na wozie: schemat (DTO)'), sw('#7a2e45', 'biblioteczka na wozie: typ'),
        sw(this.app.theme.street[0], 'ulica: importuje (strzałka do importowanego)', 'band'), sw(this.app.theme.street[1], 'ulica: importowany przez', 'band'),
        sw(STREET_COL.cargo, 'ulica z wybranym ładunkiem', 'band'), sw(STREET_COL.flow, 'ulica tworząca wybrany przepływ', 'band'),
        sw(this.app.theme.plinth, 'cokół i chorągiew z liczbą osiedli: budynek współdzielony'),
        sw(COL.writer, 'pisze encję', 'ring'), sw(COL.reader, 'czyta encję', 'ring'), sw(COL.user, 'używa ładunku', 'ring'),
        sw(COL.caller, 'woła wybrany endpoint', 'ring'), sw('#f0a02a', 'rusztowanie i dźwig: otwarty PR (poza turą)'),
        sw('#d9433a', 'dymek: poważne'), sw('#f0b429', 'dymek: ostrzeżenie'), sw('#6b8fb5', 'dymek: informacja')),
      h('h3', null, 'Zmiany w PR (tura)'),
      h('p', { class: 'muted' }, 'W turze zmienione pliki mają kolor i znaczek nad budynkiem; reszta miasta jest przygaszona. Pliki bez budynku stoją jako półprzezroczyste duchy na tymczasowej działce, przerywana żółta strzałka łączy dwa końce przeniesienia między osiedlami.'),
      h('ul', { class: 'lg-list lg-changes' }, ...SHOWN.map((s) => h('li', null, changeDot(s), CHANGE_STYLE[s].label))),
      h('h3', null, 'Klawisze'),
      h('ul', { class: 'keys' },
        h('li', null, h('kbd', null, 'lewy'), ' obrót, ', h('kbd', null, 'prawy'), '/', h('kbd', null, 'Shift'), ' przesuwanie, ', h('kbd', null, 'kółko'), ' zoom do kursora'),
        h('li', null, h('kbd', null, 'W A S D'), '/strzałki przesuwanie, ', h('kbd', null, 'Q E'), ' obrót, ', h('kbd', null, 'R F'), ' pochylenie, ', h('kbd', null, '+ −'), ' zoom'),
        h('li', null, h('kbd', null, 'Home'), ' cała kraina, ', h('kbd', null, 'Esc'), ' zamknij lub odznacz, ', h('kbd', null, '/'), ' szukaj'),
        h('li', null, 'Podwójne kliknięcie budynku: wejście do środka (prefabrykat); kierunki kamery: przycisk „Sterowanie”'),
        h('li', null, 'Dotyk: jeden palec przesuwa mapę; dwa palce: rozsunięcie przybliża, przesunięcie obraca i pochyla, skręt obraca'),
        h('li', null, h('kbd', null, '1'), '…', h('kbd', null, '9'), ' osiedla z rankingu, ', h('kbd', null, 'G'), ' lista „Gdzie patrzeć”'),
        h('li', null, h('kbd', null, 'O'), ' obchód (', h('kbd', null, '→'), '/', h('kbd', null, 'Spacja'), ' dalej, ', h('kbd', null, '←'), ' wstecz, ', h('kbd', null, 'U'), ' przydatne, ', h('kbd', null, 'N'), ' szum), ',
          h('kbd', null, 'M'), ' macierz, ', h('kbd', null, 'K'), ' kronika, ', h('kbd', null, '?'), ' pomoc, ', h('kbd', null, 'L'), ' legenda'),
        h('li', null, 'Tura: ', h('kbd', null, 'C'), ' cały PR, ', h('kbd', null, 'N'), '/', h('kbd', null, 'P'), ' następny/poprzedni, ', h('kbd', null, '1'), ' ekipa, ', h('kbd', null, '2'), ' remont, ', h('kbd', null, '3'), ' przyjmij, ', h('kbd', null, '0'), ' cofnij, ', h('kbd', null, 'Spacja'), ' auto')));
  }
}
