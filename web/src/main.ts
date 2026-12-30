// Entry point: pick the data source (API or fixture), check WebGL, start the app.
import './style.css';
import './looks.css';
import { App } from './app/app';
import { apiHealthy, HttpSource, type DataSource } from './data/source';
import { FixtureSource } from './data/fixtureSource';
import { buildCatalogWorld } from './data/catalogWorld';
import { readUrl } from './app/state';
import { h } from './ui/dom';
import { chooseLook, LOOK, LOOK_IDS, LOOKS } from './logic/look';

document.documentElement.dataset.look = LOOK;
document.body.append(h('div', { class: 'looks', role: 'group', 'aria-label': 'Wygląd' }, 'Wygląd:',
  ...LOOK_IDS.map((l) => h('button', { class: 'btn', type: 'button', 'aria-pressed': String(l === LOOK), onclick: () => chooseLook(l) }, LOOKS[l].label))));
import { WebGLUnavailable } from './scene/stage';

function webglAvailable(): boolean {
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') || c.getContext('webgl'));
  } catch {
    return false;
  }
}

function fatal(root: HTMLElement, title: string, msg: string, retry = false): void {
  root.replaceChildren(h('div', { class: 'fatal', role: 'alert' }, h('h1', null, title), h('p', null, msg),
    retry ? h('button', { class: 'btn primary', type: 'button', onclick: () => location.reload() }, 'Spróbuj ponownie') : null,
    !readUrl().fixture ? h('p', null, h('a', { href: '?fixture=1' }, 'Otwórz dane przykładowe')) : null));
}

async function boot(): Promise<void> {
  const root = document.getElementById('app')!;
  root.append(h('div', { class: 'scene' }));
  if (!webglAvailable()) {
    fatal(root, 'Brak WebGL', 'Ta przeglądarka lub karta graficzna nie udostępnia WebGL, a Code City rysuje miasta w 3D. Włącz akcelerację sprzętową albo użyj innej przeglądarki.');
    return;
  }
  const url = readUrl();
  let source: DataSource;
  let notice: string | null = null;
  if (url.catalog) {
    // hidden developer aid: every building model side by side
    source = new FixtureSource(undefined, { key: 'katalog', name: 'Katalog budynków', world: buildCatalogWorld });
    notice = 'Katalog modeli';
  } else if (url.fixture) {
    source = new FixtureSource();
    notice = 'Dane przykładowe';
  } else if (await apiHealthy()) {
    source = new HttpSource();
  } else {
    source = new FixtureSource();
    notice = 'Serwer niedostępny: dane przykładowe';
  }
  let app: App;
  try {
    app = new App(root, source, notice);
  } catch (e) {
    if (e instanceof WebGLUnavailable) { fatal(root, 'Brak WebGL', 'Nie udało się utworzyć kontekstu WebGL.'); return; }
    throw e;
  }
  (window as unknown as { codecity: App }).codecity = app;
  try {
    await app.start();
  } catch (e) {
    fatal(root, 'Nie udało się wczytać mapy', (e as Error).message || String(e), true);
  }
}

void boot();
