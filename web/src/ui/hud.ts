// HUD: top bar (project, Plan | Ruch, search, dependency toggles, pull requests, and the "⋯" menu with the matrix,
// the chronicle, rescan and the scan time), the map tools at the bottom left (ui/tools.ts), legend. The project's numbers live in the legend.
import type { App } from '../app/app';
import { h, plural } from './dom';
import { icon } from './icons';
import { MapTools } from './tools';
import { DepToggles } from './depToggles';
import { SearchBox } from './searchBox';
import { Legend } from './legend';
import { openPrPicker } from './prPicker';
import { CameraSettings } from './cameraSettings';
import { MoreMenu } from './moreMenu';
import { ModeSwitch } from './modeSwitch';
import { RUCH_NOTE, RUCH_NOTE_SHORT } from '../logic/mode';

const RUCH_NOTE_KEY = 'codecity:ruch-note-seen';
const ruchNoteDismissed = (): boolean => { try { return localStorage.getItem(RUCH_NOTE_KEY) === '1'; } catch { return false; } };

export class Hud {
  private projectSel: HTMLSelectElement;
  private prBtn: HTMLButtonElement;
  private loading: HTMLElement;
  private notice: HTMLElement;
  private search: SearchBox;
  private legend: Legend;
  private followChip: HTMLElement;
  private tools: MapTools;
  private deps: DepToggles;
  private scanInfo: HTMLElement;
  controls: CameraSettings;
  private top: HTMLElement;
  private searchBtn: HTMLButtonElement;
  more: MoreMenu;
  private modes: ModeSwitch[];
  private ruchNote: HTMLElement;

  constructor(root: HTMLElement, private app: App) {
    this.projectSel = h('select', { class: 'sel', 'aria-label': 'Projekt', onchange: () => void app.loadProject(this.projectSel.value) });
    this.prBtn = h('button', { class: 'btn primary', type: 'button', onclick: () => openPrPicker(app) }, 'Pull requesty');
    this.search = new SearchBox(app);
    this.notice = h('span', { class: 'notice', hidden: true });
    // the scan's sha and time, shown under "Przelicz mapę" in the "⋯" menu
    this.scanInfo = h('span', { class: 'scan-info muted' });
    // phones: a search icon that opens the field over the bar, and the "⋯" menu
    this.searchBtn = h('button', { class: 'icon-btn search-btn', type: 'button', 'aria-label': 'Szukaj na mapie', title: 'Szukaj', html: icon('search'),
      onclick: () => this.setSearching(true) });
    const cancel = h('button', { class: 'icon-btn search-cancel', type: 'button', 'aria-label': 'Zamknij wyszukiwanie', html: icon('close'), onclick: () => this.setSearching(false) });
    this.search.el.append(cancel);
    this.search.onDone = () => this.setSearching(false);
    // the two maps: in the top bar on wide screens, at the bottom left on phones
    this.modes = [new ModeSwitch(app, 'in-bar'), new ModeSwitch(app, 'floating')];
    // one short line that can be dismissed for good (the full text stays in its tooltip and in the help)
    this.ruchNote = h('div', { class: 'ruch-note', role: 'note', title: RUCH_NOTE },
      h('span', { class: 'rn-mark', 'aria-hidden': 'true' }, 'i'),
      h('span', { class: 'rn-short' }, RUCH_NOTE_SHORT),
      h('button', { class: 'rn-x', type: 'button', 'aria-label': 'Schowaj tę uwagę', title: 'Schowaj (pełny tekst jest w pomocy „?”)',
        onclick: () => { try { localStorage.setItem(RUCH_NOTE_KEY, '1'); } catch { /* private mode */ } this.ruchNote.hidden = true; } }, '×'));
    this.more = new MoreMenu(app, () => ({ scan: this.scanInfo.textContent ?? '', notice: app.notice }));
    this.top = h('header', { class: 'topbar' },
      h('div', { class: 'brand' }, h('span', { class: 'logo', 'aria-hidden': 'true' }), h('span', null, 'Code City')),
      h('label', { class: 'field project' }, h('span', { class: 'sr' }, 'Projekt'), this.projectSel),
      this.modes[0].el,
      this.search.el,
      this.prBtn, this.notice, this.searchBtn, this.more.button);
    const top = this.top;
    this.legend = new Legend(app);
    this.followChip = h('button', { class: 'chip follow', type: 'button', hidden: true, onclick: () => { app.follow = null; app.sync(); } }, 'Jedziesz za wozem · zatrzymaj');
    this.controls = new CameraSettings(app);
    this.tools = new MapTools(app, [this.controls.button, this.legend.button]);
    this.deps = new DepToggles(app);
    this.search.el.after(this.deps.el);
    // wide screens: the left column of the frame, the owner's list on top and the map tools at the bottom
    const dock = h('div', { class: 'leftdock' }, this.tools.el);
    this.loading = h('div', { class: 'loading', role: 'status' }, h('div', { class: 'spinner' }), h('span', null, 'Wczytuję…'));
    root.append(top, this.more.el, this.modes[1].el, this.ruchNote, dock, this.legend.el, this.controls.el, this.followChip, this.loading);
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
    const pr = app.turnCtl.turn?.pr;
    this.prBtn.replaceChildren(...(pr ? [`Tura: ${pr.number ? '#' + pr.number : pr.title.slice(0, 18)}`]
      : [h('span', { class: 'long' }, 'Pull requesty'), h('span', { class: 'short' }, 'PR')]));
    this.prBtn.setAttribute('aria-label', pr ? `Tura: ${pr.number ? '#' + pr.number + ' ' : ''}${pr.title}` : 'Pull requesty');
    this.prBtn.classList.toggle('active', !!pr);
    const p = app.projects.find((x) => x.key === app.key);
    if (p) this.prBtn.title = `${p.prCount} ${plural(p.prCount, 'otwarty pull request', 'otwarte pull requesty', 'otwartych pull requestów')}`;
    this.followChip.hidden = app.follow === null;
    this.deps.render();
    this.tools.render();
    for (const m of this.modes) m.render();
    this.ruchNote.hidden = !app.world || app.shown !== 'ruch' || ruchNoteDismissed();
    document.body.classList.toggle('mode-ruch', app.shown === 'ruch');
    // rescanning needs the real server
    const canRescan = !app.fixtureMode && !!app.source.rescan;
    if (canRescan) {
      const sha = (app.world?.project.sha || p?.sha || '').slice(0, 7);
      const at = app.world?.project.scannedAt || p?.scannedAt || '';
      this.scanInfo.textContent = [sha, at ? timeShort(at) : ''].filter(Boolean).join(' · ');
      this.scanInfo.title = at ? `Skan ${sha} z ${new Date(at).toLocaleString('pl-PL')}` : sha;
    }
    this.projectSel.title = p ? `${p.name}${app.notice ? ' · ' + app.notice : ''}` : '';
    if (this.more.open) this.more.render();
    this.legend.render();
  }

  updateCompass(): void { this.tools.updateCompass(); }
}

/** "dziś 10:32" or "12 gru 10:32" for a scan time. */
function timeShort(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const t = d.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? 'dziś ' + t : d.toLocaleDateString('pl-PL', { day: 'numeric', month: 'short' }) + ' ' + t;
}
