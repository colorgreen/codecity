// HUD: top bar (project, search, lens, flows layer, pull requests, rescan), view presets, compass, legend, stats.
import type { App } from '../app/app';
import { h, num, plural } from './dom';
import { icon } from './icons';
import { INSIGHT_LENSES, LENSES, type Lens } from '../logic/lens';
import { SearchBox } from './searchBox';
import { Legend } from './legend';
import { openPrPicker } from './prPicker';
import { CameraSettings } from './cameraSettings';
import { MoreMenu } from './moreMenu';

export class Hud {
  private projectSel: HTMLSelectElement;
  private lensSel: HTMLSelectElement;
  private prBtn: HTMLButtonElement;
  private stats: HTMLElement;
  private compass: HTMLButtonElement;
  private needle: HTMLElement;
  private loading: HTMLElement;
  private notice: HTMLElement;
  private search: SearchBox;
  private legend: Legend;
  private followChip: HTMLElement;
  private flowsBtn: HTMLButtonElement;
  private rescanBtn: HTMLButtonElement;
  private scanInfo: HTMLElement;
  controls: CameraSettings;
  private top: HTMLElement;
  private matrixBtn: HTMLButtonElement;
  private chronBtn: HTMLButtonElement;
  private searchBtn: HTMLButtonElement;
  more: MoreMenu;

  constructor(root: HTMLElement, private app: App) {
    this.projectSel = h('select', { class: 'sel', 'aria-label': 'Projekt', onchange: () => void app.loadProject(this.projectSel.value) });
    this.lensSel = h('select', { class: 'sel', 'aria-label': 'Soczewka kolorów', onchange: () => app.setLens(this.lensSel.value as Lens) },
      ...LENSES.map((l) => h('option', { value: l.id }, l.label)));
    this.prBtn = h('button', { class: 'btn primary', type: 'button', onclick: () => openPrPicker(app) }, 'Pull requesty');
    this.search = new SearchBox(app);
    this.notice = h('span', { class: 'notice', hidden: true });
    this.flowsBtn = h('button', { class: 'btn layer-btn', type: 'button', title: 'Warstwa przepływów między osiedlami i miastami',
      onclick: () => { app.layers.flows = !app.layers.flows; app.sync(); } }, h('span', { class: 'ico-wrap', html: icon('flow') }), h('span', { class: 'long' }, 'Przepływy'));
    this.rescanBtn = h('button', { class: 'btn rescan', type: 'button', title: 'Przelicz mapę z aktualnego stanu repozytorium', onclick: () => void app.rescan() });
    this.scanInfo = h('span', { class: 'scan-info muted' });
    // the matrix and the chronicle on wide screens (on phones they live in the "⋯" menu)
    this.matrixBtn = h('button', { class: 'btn layer-btn desk-only', type: 'button', title: 'Macierz zależności (M)', onclick: () => app.matrix.toggle() },
      h('span', { class: 'ico-wrap', html: icon('grid') }), h('span', { class: 'long' }, 'Macierz'));
    this.chronBtn = h('button', { class: 'btn layer-btn desk-only', type: 'button', title: 'Kronika: gdzie budowali agenci, tydzień po tygodniu (K)', onclick: () => void app.chronicle.toggle() },
      h('span', { class: 'ico-wrap', html: icon('chronicle') }), h('span', { class: 'long' }, 'Kronika'));
    // phones: a search icon that opens the field over the bar, and the "⋯" menu
    this.searchBtn = h('button', { class: 'icon-btn search-btn', type: 'button', 'aria-label': 'Szukaj na mapie', title: 'Szukaj', html: icon('search'),
      onclick: () => this.setSearching(true) });
    const cancel = h('button', { class: 'icon-btn search-cancel', type: 'button', 'aria-label': 'Zamknij wyszukiwanie', html: icon('close'), onclick: () => this.setSearching(false) });
    this.search.el.append(cancel);
    this.search.onDone = () => this.setSearching(false);
    this.more = new MoreMenu(app, () => ({ scan: this.scanInfo.textContent ?? '', notice: app.notice }));
    this.top = h('header', { class: 'topbar' },
      h('div', { class: 'brand' }, h('span', { class: 'logo', 'aria-hidden': 'true' }), h('span', null, 'Code City')),
      h('label', { class: 'field project' }, h('span', { class: 'sr' }, 'Projekt'), this.projectSel),
      this.search.el,
      h('label', { class: 'field lens' }, h('span', { class: 'lbl-s' }, 'Soczewka'), this.lensSel),
      this.flowsBtn, this.matrixBtn, this.chronBtn, this.prBtn, this.rescanBtn, this.scanInfo, this.notice, this.searchBtn, this.more.button);
    const top = this.top;
    const btn = (label: string, title: string, f: () => void, short?: string) => h('button', { class: 'btn view', type: 'button', title, 'aria-label': title, onclick: f },
      h('span', { class: 'v-long' }, label), h('span', { class: 'v-short', 'aria-hidden': 'true' }, short ?? label.slice(0, 1)));
    this.needle = h('span', { class: 'needle', html: icon('compass') });
    this.compass = h('button', { class: 'compass', type: 'button', title: 'Obróć na północ', 'aria-label': 'Kompas: obróć na północ', onclick: () => app.preset('north') },
      this.needle, h('span', { class: 'n' }, 'N'));
    this.legend = new Legend(app);
    this.stats = h('div', { class: 'stats' });
    this.followChip = h('button', { class: 'chip follow', type: 'button', hidden: true, onclick: () => { app.follow = null; app.sync(); } }, 'Jedziesz za wozem · zatrzymaj');
    const views = h('nav', { class: 'views', 'aria-label': 'Widoki' },
      btn('Cała kraina', 'Cała kraina (Home)', () => app.preset('land'), '⌂'),
      btn('Plan', 'Plan z góry', () => app.preset('plan'), '▦'),
      btn('Izometria', 'Widok izometryczny', () => app.preset('iso'), '◇'),
      btn('Z ulicy', 'Widok z poziomu ulicy', () => app.preset('street'), '⛯'));
    this.controls = new CameraSettings(app);
    const corner = h('div', { class: 'corner' }, this.compass, views, h('div', { class: 'corner-row' }, this.controls.button, this.legend.button));
    this.loading = h('div', { class: 'loading', role: 'status' }, h('div', { class: 'spinner' }), h('span', null, 'Wczytuję…'));
    root.append(top, this.more.el, corner, this.legend.el, this.controls.el, this.stats, this.followChip, this.loading);
    if (app.notice) { this.notice.textContent = app.notice; this.notice.hidden = false; }
  }

  /** Phones: the search field over the top bar while searching. */
  setSearching(on: boolean): void {
    this.top.classList.toggle('searching', on);
    if (on) this.search.focus();
  }

  setLoading(msg: string | null): void {
    this.loading.hidden = !msg;
    if (msg) this.loading.querySelector('span')!.textContent = msg;
  }

  focusSearch(): void { this.search.focus(); }
  toggleLegend(): void { this.legend.toggle(); }

  render(): void {
    const app = this.app;
    if (this.projectSel.options.length !== app.projects.length) {
      this.projectSel.replaceChildren(...app.projects.map((p) => h('option', { value: p.key }, p.name)));
    }
    this.projectSel.value = app.key;
    // the owner's view lenses come first when the server offers insights
    const lenses = app.insights.available ? [...INSIGHT_LENSES, ...LENSES] : LENSES;
    if (this.lensSel.options.length !== lenses.length) this.lensSel.replaceChildren(...lenses.map((l) => h('option', { value: l.id }, l.label)));
    this.lensSel.value = app.lens;
    const pr = app.turnCtl.turn?.pr;
    this.prBtn.replaceChildren(...(pr ? [`Tura: ${pr.number ? '#' + pr.number : pr.title.slice(0, 18)}`]
      : [h('span', { class: 'long' }, 'Pull requesty'), h('span', { class: 'short' }, 'PR')]));
    this.prBtn.setAttribute('aria-label', pr ? `Tura: ${pr.number ? '#' + pr.number + ' ' : ''}${pr.title}` : 'Pull requesty');
    this.prBtn.classList.toggle('active', !!pr);
    const p = app.projects.find((x) => x.key === app.key);
    if (p) this.prBtn.title = `${p.prCount} ${plural(p.prCount, 'pull request', 'pull requesty', 'pull requestów')}`;
    const s = app.world?.stats;
    if (s) {
      this.stats.textContent = `${num(s.files)} ${plural(s.files, 'budynek', 'budynki', 'budynków')} · ${num(s.nloc)} linii · ` +
        `${num(app.world!.areas.length)} ${plural(app.world!.areas.length, 'osiedle', 'osiedla', 'osiedli')} · ${num(s.endpoints)} ${plural(s.endpoints, 'furtka', 'furtki', 'furtek')} · ` +
        `${num(s.shapes)} ${plural(s.shapes, 'ładunek', 'ładunki', 'ładunków')} · ` +
        `${num(s.routes)} ${plural(s.routes, 'droga', 'drogi', 'dróg')} · CC>10: ${num(s.overCc)}`;
      this.stats.title = `Ref ${app.world!.project.ref} (${app.world!.project.sha.slice(0, 8)})`;
    }
    this.followChip.hidden = app.follow === null;
    this.flowsBtn.setAttribute('aria-pressed', String(app.layers.flows));
    this.flowsBtn.hidden = !app.world?.flows.length;
    // rescanning needs the real server
    const canRescan = !app.fixtureMode && !!app.source.rescan;
    this.rescanBtn.hidden = !canRescan;
    this.scanInfo.hidden = !canRescan;
    if (canRescan) {
      this.rescanBtn.disabled = app.rescanning;
      this.rescanBtn.setAttribute('aria-busy', String(app.rescanning));
      this.rescanBtn.replaceChildren(app.rescanning ? h('span', { class: 'spinner small', 'aria-hidden': 'true' }) : h('span', { class: 'ico-wrap', html: icon('rescan') }),
        h('span', { class: 'long' }, app.rescanning ? 'Przeliczam…' : 'Przelicz'));
      const sha = (app.world?.project.sha || p?.sha || '').slice(0, 7);
      const at = app.world?.project.scannedAt || p?.scannedAt || '';
      this.scanInfo.textContent = [sha, at ? timeShort(at) : ''].filter(Boolean).join(' · ');
      this.scanInfo.title = at ? `Skan ${sha} z ${new Date(at).toLocaleString('pl-PL')}` : sha;
    }
    this.chronBtn.hidden = !app.source.chronicle;
    this.matrixBtn.setAttribute('aria-pressed', String(app.matrix.open && !app.matrix.min));
    this.chronBtn.setAttribute('aria-pressed', String(app.chronicle.open));
    this.projectSel.title = p ? `${p.name}${app.notice ? ' · ' + app.notice : ''}` : '';
    if (this.more.open) this.more.render();
    this.legend.render();
  }

  updateCompass(): void {
    const st = this.app.stage, c = st.rig.cur;
    const a = st.project(c.tx, 0, c.tz), b = st.project(c.tx, 0, c.tz - 10);
    const ang = Math.atan2(b.sx - a.sx, -(b.sy - a.sy));
    this.needle.style.transform = `rotate(${ang}rad)`;
  }
}

/** "dziś 10:32" or "12 gru 10:32" for a scan time. */
function timeShort(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const t = d.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? 'dziś ' + t : d.toLocaleDateString('pl-PL', { day: 'numeric', month: 'short' }) + ' ' + t;
}
