// "Macierz": the dependency matrix of one city, docked on the right over the map. Rows and columns are the city's
// top-level areas; a click on a header expands it into its sub-areas (one level) or folds it back. A cell is the
// imports from its row to its column (number and shade), with a coloured ring for flags and the owner's rules.
// Hover lights the flow on the map, a click opens the flow card and folds the matrix into a small chip.
import type { App } from '../app/app';
import { h, plural } from './dom';
import { icon } from './icons';
import { buildMatrix, type Matrix, type MatrixCell } from '../logic/matrix';

const MARK_LABEL: Record<string, string> = { forbidden: 'zakazany przez Ciebie', allowed: 'dopuszczony przez Ciebie', bad: 'zła architektura', warn: 'podejrzany' };

export class MatrixPanel {
  el: HTMLElement;
  private chip: HTMLButtonElement;
  open = false;
  min = false;
  cityId = '';
  expanded = new Set<string>();
  private key = '';

  constructor(root: HTMLElement, private app: App) {
    this.el = h('section', { class: 'matrix', hidden: true, role: 'dialog', 'aria-label': 'Macierz zależności' });
    this.chip = h('button', { class: 'chip matrix-chip', type: 'button', hidden: true, title: 'Pokaż macierz (M)', onclick: () => { this.min = false; this.render(); } },
      h('span', { class: 'ico-wrap', html: icon('grid') }), 'Macierz');
    root.append(this.el, this.chip);
  }

  toggle(): void {
    if (this.open && !this.min) { this.close(); return; }
    this.open = true;
    this.min = false;
    this.render();
  }

  close(): void { this.open = false; this.min = false; this.app.stage.flows?.setHover(null); this.app.stage.wake(); this.render(); }

  /** Cities worth a matrix (two or more groups) and the default one: the city with the most buildings. */
  private cities() {
    const idx = this.app.idx!;
    return this.app.world!.cities.filter((c) => idx.tree.districts(c.id).length >= 2 || idx.tree.districts(c.id).some((a) => idx.tree.children(a.id).length >= 2));
  }

  private build(cityId: string, expanded: Set<string>): Matrix {
    const app = this.app, idx = app.idx!;
    return buildMatrix({ tree: idx.tree, cityId, expanded, roads: app.world!.roads, flows: app.world!.flows,
      areaOf: idx.areaOf, cityOf: (b) => idx.building(b)?.cityId, rules: app.plan.states });
  }

  /** The default expansion of a city: none, its biggest area when it has few, or the first area whose opening shows imports. */
  private defaultExpansion(id: string): Set<string> {
    const tree = this.app.idx!.tree;
    const tops = [...tree.districts(id)].filter((a) => tree.children(a.id).length).sort((a, b) => b.buildings - a.buildings);
    const first = tree.districts(id).length < 4 && tops[0] ? new Set([tops[0].id]) : new Set<string>();
    if (this.build(id, first).total) return first;
    for (const a of tops) { const e = new Set([a.id]); if (this.build(id, e).total) return e; }
    return first;
  }

  private setCity(id: string): void {
    this.cityId = id;
    this.expanded = this.defaultExpansion(id);
  }

  /** The city to open first: the one with the most imports to read under its default expansion. */
  private defaultCity(cities: { id: string }[]): string {
    let best = cities[0].id, most = -1;
    for (const c of cities) { const n = this.build(c.id, this.defaultExpansion(c.id)).total; if (n > most) { most = n; best = c.id; } }
    return best;
  }

  render(): void {
    const app = this.app;
    if (!app.world || !app.idx) { this.el.hidden = true; this.chip.hidden = true; return; }
    if (this.key !== app.key) { this.key = app.key; this.cityId = ''; }
    const show = this.open && !this.min && !app.prefab.open;
    this.el.hidden = !show;
    this.chip.hidden = !(this.open && this.min);
    document.body.classList.toggle('has-matrix', show);
    if (!show) return;
    const cities = this.cities();
    if (!cities.length) { this.el.replaceChildren(this.head([]), h('p', { class: 'muted' }, 'Żadne miasto nie ma dwóch osiedli do porównania.')); return; }
    if (!cities.some((c) => c.id === this.cityId)) this.setCity(this.defaultCity(cities));
    const m = this.build(this.cityId, this.expanded);
    this.el.replaceChildren(this.head(cities), this.legend(m), this.table(m));
  }

  private head(cities: { id: string; name: string }[]): HTMLElement {
    return h('div', { class: 'mx-head' },
      h('h2', null, 'Macierz zależności'),
      h('div', { class: 'mx-cities', role: 'group', 'aria-label': 'Miasto' }, ...cities.map((c) => h('button', {
        class: 'btn small', type: 'button', 'aria-pressed': String(c.id === this.cityId), onclick: () => { this.setCity(c.id); this.render(); },
      }, c.name))),
      h('button', { class: 'icon-btn', type: 'button', title: 'Zamknij (M)', 'aria-label': 'Zamknij macierz', html: icon('close'), onclick: () => this.close() }));
  }

  private legend(m: Matrix): HTMLElement {
    const pct = m.total ? Math.round((m.above / m.total) * 100) : 0;
    return h('div', { class: 'mx-legend' },
      h('p', { class: 'mx-read' }, h('b', null, 'Wiersz importuje kolumnę. '), 'Komórki nad przekątną idą pod prąd.',
        m.total ? h('span', { class: 'muted' }, ` Pod prąd: ${m.above} z ${m.total} ${plural(m.total, 'importu', 'importów', 'importów')} (${pct}%).`)
          : h('span', { class: 'muted' }, ' Na tym poziomie osiedla nie importują się nawzajem: rozwiń nagłówek z ▸.')),
      h('p', { class: 'mx-key' },
        h('span', null, h('span', { class: 'mx-sw mk-bad' }), 'zła architektura'), h('span', null, h('span', { class: 'mx-sw mk-warn' }), 'podejrzany'),
        h('span', null, h('span', { class: 'mx-sw mk-forbidden' }), 'zakazany'), h('span', null, h('span', { class: 'mx-sw mk-allowed' }), 'dopuszczony'),
        h('span', { class: 'muted' }, `${this.app.compact ? 'Stuknij' : 'Kliknij'} nagłówek z ▸, żeby rozwinąć osiedle.`)));
  }

  private table(m: Matrix): HTMLElement {
    const app = this.app;
    const n = m.headers.length;
    const label = (i: number) => {
      const hd = m.headers[i];
      const mark = hd.expandable ? '▸ ' : hd.parentId ? '▾ ' : '';
      return { text: mark + hd.name, title: `${hd.path || hd.name} · ${hd.buildings} ${plural(hd.buildings, 'budynek', 'budynki', 'budynków')}${hd.expandable ? ' · kliknij, żeby rozwinąć' : hd.parentId ? ' · kliknij, żeby zwinąć' : ''}` };
    };
    const toggle = (i: number) => {
      const hd = m.headers[i];
      if (hd.expandable) this.expanded.add(hd.id);
      else if (hd.parentId) {
        // fold the parent back (and everything expanded under it)
        const sub = app.idx!.tree.subtree(hd.parentId);
        for (const id of [...this.expanded]) if (sub.has(id)) this.expanded.delete(id);
      } else return;
      this.render();
    };
    const shade = (c: MatrixCell) => (c.count && m.max ? 0.12 + 0.68 * (Math.log2(1 + c.count) / Math.log2(1 + m.max)) : 0);
    const grid = h('div', { class: 'mx-grid', style: `grid-template-columns: minmax(110px, max-content) repeat(${n}, var(--mx-c, 30px))` });
    grid.append(h('span', { class: 'mx-corner' }));
    for (let j = 0; j < n; j++) {
      const l = label(j);
      grid.append(h('button', { class: 'mx-ch' + (m.headers[j].parentId ? ' sub' : ''), type: 'button', title: l.title, onclick: () => toggle(j) }, h('span', null, l.text)));
    }
    for (let i = 0; i < n; i++) {
      const l = label(i);
      grid.append(h('button', { class: 'mx-rh' + (m.headers[i].parentId ? ' sub' : ''), type: 'button', title: l.title, onclick: () => toggle(i) }, l.text));
      for (let j = 0; j < n; j++) {
        const c = m.cells[i][j];
        if (i === j) { grid.append(h('span', { class: 'mx-c diag', 'aria-hidden': 'true' })); continue; }
        const up = j > i && c.count > 0;
        const tip = c.count ? `${m.headers[i].name} → ${m.headers[j].name}: ${c.count} ${plural(c.count, 'import', 'importy', 'importów')}${up ? ' · pod prąd' : ''}${c.mark ? ' · ' + MARK_LABEL[c.mark] : ''}` : '';
        const cell = h(c.count ? 'button' : 'span', {
          class: 'mx-c' + (c.count ? ' has' : '') + (up ? ' up' : '') + (c.mark ? ' mk-' + c.mark : ''), title: tip || undefined,
          style: c.count ? `--a:${shade(c).toFixed(2)}` : undefined, type: c.count ? 'button' : undefined,
        }, c.count ? String(c.count) : '');
        if (c.count && c.flow) {
          const fid = c.flow.id;
          cell.addEventListener('pointerenter', () => { app.stage.flows.setHover(fid); app.stage.wake(); });
          cell.addEventListener('pointerleave', () => { app.stage.flows.setHover(null); app.stage.wake(); });
          cell.addEventListener('click', () => { this.min = true; app.stage.flows.setHover(null); this.render(); app.select({ t: 'fl', id: fid }); });
        } else if (c.count) cell.setAttribute('title', tip + ' · bez zależności na mapie (importy między osiedlami różnych poziomów)');
        grid.append(cell);
      }
    }
    return h('div', { class: 'mx-scroll' }, grid);
  }
}
