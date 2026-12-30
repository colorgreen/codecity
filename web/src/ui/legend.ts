// Legend: building colours under the current lens, estates, the two maps (plan and traffic), map symbols and keyboard
// help. A popover: Escape
// and a click outside close it.
import type { App } from '../app/app';
import { h } from './dom';
import { KIND_COLORS, LENS_LEGEND, RAMPS, toCss, ramp } from '../logic/lens';
import { KIND_INFO, KINDS } from '../logic/kinds';
import { COL } from '../app/sceneSync';
import { zoneTone } from '../scene/theme';
import { kindThumbnails } from '../scene/thumbs';
import { trackPopover } from './popovers';
import { FLOW_COL } from '../logic/flows';
import { STREET_COL } from '../scene/streets';
import { depSwatch } from './depToggles';
import { LEVEL_COLORS } from '../logic/lens';
import { LEVEL_LABEL, SITE_STATUS } from '../logic/insights';
import { levelBadge } from './where';
import { siteFamily } from '../logic/mapLayers';
import { icon } from './icons';
import type { AttentionLevel, SiteStatus } from '../types';
import { CHANGE_STYLE, SHOWN } from '../logic/changes';
import { LINK_COL, RESOURCE_INFO } from '../logic/resources';
import { changeDot } from './cards/common';
import { TRAFFIC_KINDS, TRAFFIC_STYLE } from '../logic/traffic';
import { num, plural } from './dom';
import { roadLength } from '../logic/roadStats';
import { ABS_COL, ABS_STYLE_INFO, type AbsStyle } from '../logic/abstractions';
import { WORK_PHASES, WORK_STYLE } from '../logic/work';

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
    const key = this.app.lens + '|' + this.app.shown + '|' + this.app.key + '|' + (this.app.world?.project.sha ?? '');
    if (this.el.hidden || (!force && this.lastLens === key)) return;
    this.lastLens = key;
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
      h('p', { class: 'muted' }, 'Domyślnie na mapie stoją tylko decyzje, PR-y z problemem i praca w toku. Resztę włączasz w „Warstwach”: „Cudze” (PR-y innych osób i pytania o przejęcie ich gałęzi), „Jakość kodu” (znaki i ranking osiedli, kolory krytyczności, dymki uwag z bliska, klawisze 1–9), „Zależności” (drogi ze strzałek, pieczęcie, szlabany), „Praca agentów” (obserwacje w turze, znaki kroniki, odrzucone uwagi). G zwija listę.'),
      h('ul', { class: 'lg-list lg-marks' },
        h('li', null, h('span', { class: 'lg-mk dec', html: icon('ask') }), 'czeka na Ciebie (decyzja)'),
        ...(Object.keys(SITE_STATUS) as SiteStatus[]).map((k) => h('li', null, siteFamily(k) === 'problem'
          ? h('span', { class: 'lg-mk site', style: `--st:${SITE_STATUS[k].color}`, html: icon(SITE_STATUS[k].icon) })
          : h('span', { class: 'lg-mk site work', html: icon(SITE_STATUS[k].icon) }), (siteFamily(k) === 'problem' ? 'problem na PR: ' : 'w toku: ') + SITE_STATUS[k].label)),
        h('li', null, levelBadge('critical', 1), 'Jakość kodu: krytyczne, z numerem w rankingu'),
        h('li', null, levelBadge('bad', 2), 'Jakość kodu: złe, z numerem'),
        h('li', null, levelBadge('watch', null), 'Jakość kodu: do obserwacji'),
        h('li', null, h('span', { class: 'lg-mk more' }, '+2'), 'więcej znaczników w tym miejscu')),
      h('p', { class: 'muted' }, 'Obchód (O) prowadzi po kilku miejscach, które dziś potrzebują człowieka. Oceń każde („przydatne” albo „szum”): tak obchód uczy się, co pomijać.'),
    ] : [];
    // work ordered here from a building card: a construction site per phase, an issue only as a notice board
    const work = this.app.source.work ? [
      h('h3', null, 'Praca zlecona z Code City'),
      h('p', { class: 'muted' }, 'Budynek, któremu zleciłeś poprawkę („Popraw”), stoi za płotem z żurawiem w kolorze tego, jak daleko jest Friday; z daleka żuraw rośnie, żeby był widoczny. Samo zgłoszenie („Issue”) to tablica przy budynku. Gdy PR wejdzie albo issue zostanie zamknięte, znak znika.'),
      h('ul', { class: 'lg-list' }, ...WORK_PHASES.map((p) => sw(WORK_STYLE[p].color, (WORK_STYLE[p].mark === 'site' ? 'żuraw: ' : 'tablica: ') + WORK_STYLE[p].legend, WORK_STYLE[p].mark === 'sign' ? 'sign' : ''))),
    ] : [];
    // the project's numbers: once here, not on the map
    const w = this.app.world, s = w?.stats, road = s ? roadLength(s.roads) : null;
    const project = s && w ? [
      h('h3', null, 'Ten projekt'),
      h('p', { class: 'muted lg-stats', title: `Ref ${w.project.ref} (${w.project.sha.slice(0, 8)})` + (road ? ` · ${road.title}` : '') },
        `${num(s.files)} ${plural(s.files, 'budynek', 'budynki', 'budynków')} · ${num(s.nloc)} linii · ${num(w.areas.length)} ${plural(w.areas.length, 'osiedle', 'osiedla', 'osiedli')} · `
        + `${num(s.endpoints)} ${plural(s.endpoints, 'furtka', 'furtki', 'furtek')} · ${num(s.shapes)} ${plural(s.shapes, 'ładunek', 'ładunki', 'ładunków')} · `
        + `${num(s.routes)} ${plural(s.routes, 'droga', 'drogi', 'dróg')} · funkcji ze złożonością ponad 10: ${num(s.overCc)}` + (road ? ` · sieć dróg ${num(road.total)} m` : '')),
    ] : [];
    this.body.replaceChildren(
      ...project,
      ...owner,
      ...work,
      h('h3', null, 'Budynki'),
      h('p', { class: 'muted' }, 'Kształt budynku = rola pliku, wielkość = rozmiar pliku (wysokość niczego nie mierzy). Wyspa z miastem = komponent, osiedle = katalog, budka celna przy moście = grupa endpointów. Encje, schematy i typy nie są budynkami: jeżdżą wozami jako ładunek (na mapie Ruch).'),
      ...(colours ? [colours, h('p', { class: 'muted' }, 'Soczewka barwi całe budynki; kształty nadal pokazują rolę pliku.')] : []),
      kinds,
      h('h3', null, 'Osiedla'),
      h('ul', { class: 'lg-list' },
        ...(this.app.theme.zones ? [sw(`linear-gradient(90deg,${this.app.theme.zones.map(toCss).join(',')})`, 'dzielnica: każda ma swój odcień, tylko po to, żeby ją rozpoznać')] : []),
        sw(zoneTone(this.app.theme, null, 1), 'osiedle (podkatalog), jaśniejsze = głębiej'), sw(this.app.theme.paved[0], 'centrum: wspólne budynki', 'paved'),
        sw(this.app.theme.hedge, 'ciemniejsza linia: granica dzielnicy'), sw(this.app.theme.border, 'jasna linia: granica osiedla'),
        sw(this.app.theme.lot, 'jasna działka pod budynkiem'),
        sw(this.app.theme.wall, 'niski mur z jedną bramą: osiedle zamknięte (z zewnątrz wchodzi się tylko przez jedno wejście)')),
      h('p', { class: 'muted' }, 'Przybudówki na działce budynku to jego pliki towarzyszące: ogródek z grządkami = historyjki (stories, jedna grządka na historyjkę), strażnica = testy, farbiarnia = style, skrzynie = dane testowe, tablica = dokumentacja, szyld przy drzwiach = plik index. Zmiana takiego pliku barwi tylko przybudówkę.'),
      h('p', { class: 'muted' }, 'Osiedle możesz przestawić ręką: zaznacz je i wybierz „Przenieś”, potem kliknij (lub stuknij) nowe miejsce i „Postaw tutaj”. Zielony obrys: można, czerwony: za blisko innego osiedla, rzeki albo poza wyspą. Toast pozwala cofnąć.'),
      h('h3', null, 'Kraina'),
      h('ul', { class: 'lg-list' },
        sw(this.app.theme.ground, 'wyspa: jeden komponent (backend, frontend, infrastruktura), jasny cokół nad wodą'),
        sw(this.app.theme.river, 'rzeka: oddziela front (jeden brzeg) od backendu (drugi brzeg)'),
        sw(this.app.theme.deck, 'most: kontrakt API, którym front woła backend; szerszy = więcej dróg; jeden most może nieść kilka bram'),
        sw(this.app.theme.deck, 'pomost: API, którego nikt na mapie nie woła (kończy się nad wodą)'),
        sw(this.app.theme.net.ferry, 'prom: przerywana linia na wodzie, import między wyspami bez mostu', 'road-w'),
        sw(this.app.theme.toll, 'budka celna: brama, wejście API na brzegu backendu')),
      h('h3', null, 'Dwie mapy: Plan i Ruch'),
      h('p', { class: 'muted' }, 'Te same drogi, dwie mapy (przełącznik „Plan | Ruch” na górnym pasku, na telefonie w lewym dolnym rogu, klawisz T). Plan pokazuje zależności: kto bez kogo nie zadziała. Ruch pokazuje, którędy jadą dane: zapytania przez mosty i dostawy do zasobów.'),
      h('h3', null, 'Plan: zależności'),
      h('p', { class: 'muted' }, 'Droga ze strzałek (›››) = wszystkie importy i wywołania z jednego osiedla (lub miasta) do drugiego. Strzałki wskazują od zależnego do tego, od czego zależy. Jeden kierunek zajmuje całą drogę, dwa kierunki jadą każdy swoją połową. Szersza droga ze strzałek = więcej importów. Na planie nic nie jeździ. Zależności wszystkich osiedli pokazuje warstwa „Zależności” (domyślnie wyłączona); po zaznaczeniu osiedla widać całą jego sieć, po zaznaczeniu budynku tylko jego drogi.'),
      h('ul', { class: 'lg-list' },
        sw(this.app.theme.flow, 'czysta zależność', 'band'),
        h('li', null, depSwatch(this.app, 'both'), 'Zależność w obie strony: dwa osiedla (lub pliki) zależą od siebie nawzajem'),
        sw(FLOW_COL.warn, 'podejrzana: importy w górę warstw', 'band'),
        sw(FLOW_COL.bad, 'zła architektura: cykl osiedli albo import między miastami z pominięciem API', 'band'),
        h('li', null, h('span', { class: 'sign sg-seal static' }, h('span', { class: 'sg-ico', html: icon('seal') })), 'pieczęć: kierunek dopuszczony przez Ciebie (droga spokojna)'),
        h('li', null, h('span', { class: 'sign sg-barrier static' }, h('span', { class: 'sg-ico', html: icon('barrier') })), 'szlaban: kierunek zakazany, który wciąż istnieje'),
        h('li', null, depSwatch(this.app, 'out'), '„Zależy od”: strzałki od zaznaczonego budynku lub osiedla do tego, co importuje; osiedla na końcach mają obrys w tym kolorze'),
        h('li', null, depSwatch(this.app, 'in'), '„Używają go”: strzałki od tych, które go importują, do niego (obie grupy włączasz i wyłączasz w górnym pasku)'),
        h('li', null, depSwatch(this.app, 'internal'), 'ulica „Wewnątrz osiedla”: cienka szara linia, importy między plikami zaznaczonego osiedla (domyślnie wyłączone)'),
        h('li', null, h('span', { class: 'dep-sw dep-sw-impl', 'aria-hidden': 'true' }), 'strzałka „implementuje” (po wybraniu budynku): wzdłuż dróg od implementacji do interfejsu lub klasy bazowej, z pustym grotem; przerywana = pasuje metodami, bez dziedziczenia; nigdy do tych, którzy go używają'),
        sw(STREET_COL.cargo, 'ulica z wybranym kształtem danych', 'band'), sw(STREET_COL.flow, 'przyłącze tworzące wybraną zależność', 'band'),
        sw(LINK_COL.plain, 'przyłącze zasobu: osiedle używa bazy, plików, kolejki', 'band'), sw(LINK_COL.bypass, 'przyłącze na skróty (bypass): warstwa API/UI sięga do zasobu bezpośrednio', 'band')),
      h('p', { class: 'muted' }, 'Gdy drogą biegną też spokojne zależności, kolor ostrzeżenia ma co najmniej co trzecia strzałka. Z daleka czyste zależności są półprzezroczyste, najmniejsze znikają; podejrzane i zakazane zostają w pełnej sile. Flagi, plątaniny, Twoje reguły, macierz i „Zleć refaktor” należą do planu.'),
      h('h3', null, 'Abstrakcje'),
      h('p', { class: 'muted' }, 'Interfejsy, klasy abstrakcyjne, rodziny strategii i fasady osiedli. A używa B: strzałka A → B; C implementuje B: strzałka C → B z pustym grotem, wzdłuż dróg; C nie dostaje strzałki do A. Styl wybierasz w „Sterowanie” (domyślnie według roli).'),
      h('ul', { class: 'lg-list' }, ...(['brama', 'krzyz', 'szkic'] as AbsStyle[]).map((st) => h('li', null,
        h('span', { class: 'abs-sw abs-sw-' + st, 'aria-hidden': 'true', style: `--c:${toCss(ABS_COL[st])}` }), h('b', null, ABS_STYLE_INFO[st].name), ': ' + ABS_STYLE_INFO[st].what))),
      h('h3', null, 'Ruch: dane w drodze'),
      h('p', { class: 'muted' }, 'Linie ruchu jadą w stronę danych. Zapytanie wyjeżdża z osiedla, które woła API, przez most do osiedla, które je obsługuje; odpowiedź wraca tą samą drogą drugim pasem. Zapis to dostawa do zasobu, odczyt to urobek, który z niego wyjeżdża. Szerokość = liczba miejsc w kodzie.'),
      h('ul', { class: 'lg-list' }, ...TRAFFIC_KINDS.map((k) => sw(TRAFFIC_STYLE[k].color, `${TRAFFIC_STYLE[k].label}: ${TRAFFIC_STYLE[k].what}`, 'band'))),
      h('p', { class: 'muted' }, 'Wozy mają kolor linii (zapytanie niebieskie, odpowiedź malinowa), więc tam i z powrotem widać od razu. Ładunek na wozie: spichlerz = encja, skrzynie = schemat (DTO), biblioteczka = typ; pusty wóz nie wiezie rozpoznanych danych. Zaznacz encję (z urobku kopalni, z wyszukiwarki albo z ładunku), żeby zobaczyć jej rodowód: kto ją zapisuje, gdzie leży i kto ją czyta.'),
      h('h3', null, 'Zasoby'),
      h('p', { class: 'muted' }, 'Skąd system bierze surowce: każdy zasób wynika z integracji widocznej w kodzie.'),
      h('ul', { class: 'lg-list' }, ...(Object.keys(RESOURCE_INFO) as (keyof typeof RESOURCE_INFO)[]).map((k) => h('li', null, h('b', null, RESOURCE_INFO[k].place), ': ' + RESOURCE_INFO[k].what))),
      h('h3', null, 'Drogi'),
      h('p', { class: 'muted' }, 'Jedna zaplanowana sieć dróg z łukami, o możliwie najmniejszej łącznej długości; zależności (na planie) i ruch (na mapie Ruch) leżą na tych samych drogach. Z daleka widać tylko aleje, mosty i prom; uliczki i dojazdy pojawiają się z bliska.'),
      h('ul', { class: 'lg-list' },
        sw(this.app.theme.net.avenue, 'aleja: przez wyspę, między dzielnicami, od mostów', 'road-w'), sw(this.app.theme.deck, 'most i pomost: przez rzekę', 'road-w'),
        sw(this.app.theme.net.lane, 'uliczka: wewnątrz osiedla', 'road-w'), sw(this.app.theme.net.drive, 'dojazd: do drzwi budynku', 'road-w'),
        sw(this.app.theme.roadSel, 'podświetlona droga: wywołania zaznaczonego obiektu', 'road-w')),
      h('h3', null, 'Znaki na budynkach'),
      h('ul', { class: 'lg-list' },
        sw(this.app.theme.plinth, 'cokół i chorągiew z liczbą osiedli: budynek współdzielony (warstwa „Zależności” albo kolory „Wspólne”)'),
        sw(COL.writer, 'pisze encję', 'ring'), sw(COL.reader, 'czyta encję', 'ring'), sw(COL.user, 'używa kształtu danych', 'ring'),
        sw(COL.caller, 'woła wybrany endpoint', 'ring'), sw('#3b78c4', 'rusztowanie i dźwig: otwarty PR (poza przeglądem PR-a)'),
        sw('#d9433a', 'dymek: poważne'), sw('#f0b429', 'dymek: ostrzeżenie'), sw('#6b8fb5', 'dymek: informacja')),
      h('h3', null, 'Zmiany w PR (przegląd PR-a)'),
      h('p', { class: 'muted' }, 'Przegląd PR-a zawsze pokazuje plan: PR to zmiana planu. Wszystkie zmienione pliki od razu mają kolor i znaczek nad budynkiem; reszta miasta jest przygaszona. Pliki bez budynku stoją jako półprzezroczyste duchy na tymczasowej działce, przerywana żółta strzałka łączy dwa końce przeniesienia między osiedlami.'),
      h('ul', { class: 'lg-list lg-changes' }, ...SHOWN.map((s) => h('li', null, changeDot(s), CHANGE_STYLE[s].label))),
      h('p', { class: 'muted' }, 'Propozycja przebudowy ma przełącznik „Przed | Po” (P): „Przed” to dzisiejsze miasto ze zmianami, „Po” to miasto po zmianie, w tych samych kolorach. Nowe osiedle ma zielony obrys, puste działki po przeniesionych budynkach żółty.'),
      h('p', { class: 'muted' }, 'Zmiany planu: nowe, usunięte (przerywane) i zmienione zależności oraz nowe użycia zasobów jako przewody w tych samych kolorach, furtki przy swoich bramach. Nowa zależność, która zamyka cykl albo idzie w zakazanym kierunku, leży w czerwonej poświacie z czerwonym znakiem i zdaniem po polsku; blok „Zmiany planu” w karcie PR-a wymienia ją na początku.'),
      h('ul', { class: 'lg-list' }, h('li', null, h('span', { class: 'sign sg-plan pl-added warn static' }, h('span', { class: 'sg-ico', html: icon('alert') }), h('span', { class: 'sg-t' }, 'zamyka cykl')), 'ostrzeżenie planu')),
      h('h3', null, 'Klawisze'),
      h('ul', { class: 'keys' },
        h('li', null, h('kbd', null, 'lewy'), ' obrót, ', h('kbd', null, 'prawy'), '/', h('kbd', null, 'Shift'), ' przesuwanie, ', h('kbd', null, 'kółko'), ' zoom do kursora'),
        h('li', null, h('kbd', null, 'W A S D'), '/strzałki przesuwanie, ', h('kbd', null, 'Q E'), ' obrót, ', h('kbd', null, 'R F'), ' pochylenie, ', h('kbd', null, '+ −'), ' zoom'),
        h('li', null, h('kbd', null, 'Home'), ' cała kraina, ', h('kbd', null, 'Esc'), ' zamyka po kolei to, co na wierzchu (okno, diff, wnętrze budynku, kartę), w PR na końcu dwa razy: koniec przeglądu, ', h('kbd', null, '/'), ' szukaj, ', h('kbd', null, 'T'), ' plan albo ruch'),
        h('li', null, 'Podwójne kliknięcie budynku: wejście do środka (cały kod pliku, funkcje, metryki); kierunki kamery: przycisk „Sterowanie”; lewa krawędź panelu: przeciągnij, żeby zmienić szerokość'),
        h('li', null, 'Dotyk: jeden palec przesuwa mapę; dwa palce: rozsunięcie przybliża, przesunięcie obraca i pochyla, skręt obraca'),
        h('li', null, h('kbd', null, '1'), '…', h('kbd', null, '9'), ' osiedla z rankingu, ', h('kbd', null, 'G'), ' lista „Gdzie patrzeć”'),
        h('li', null, h('kbd', null, 'O'), ' obchód (', h('kbd', null, '→'), '/', h('kbd', null, 'Spacja'), ' dalej, ', h('kbd', null, '←'), ' wstecz, ', h('kbd', null, 'U'), ' przydatne, ', h('kbd', null, 'N'), ' szum), ',
          h('kbd', null, 'M'), ' macierz, ', h('kbd', null, 'K'), ' kronika, ', h('kbd', null, '?'), ' pomoc, ', h('kbd', null, 'L'), ' legenda'),
        h('li', null, 'Przegląd PR-a: ', h('kbd', null, 'N'), '/', h('kbd', null, 'P'), ' następna/poprzednia uwaga (w propozycji ', h('kbd', null, 'P'), ' to „Przed | Po”, wstecz ', h('kbd', null, '['), '), ', h('kbd', null, '1'), ' popraw, ', h('kbd', null, '2'), ' odłóż, ', h('kbd', null, '3'), ' przyjmij, ', h('kbd', null, '0'), ' cofnij, ', h('kbd', null, 'Spacja'), ' odtwórz budowę, ', h('kbd', null, 'C'), ' wszystkie zmiany; w karcie zmiany ', h('kbd', null, '['), '/', h('kbd', null, ']'), ' poprzednia/następna zmiana'),
        h('li', null, h('kbd', null, 'Esc'), ' albo „← Mapa” na pasku u góry: z procesu, PR-a, obchodu i kroniki z powrotem do mapy, tak jak była')));
  }
}
