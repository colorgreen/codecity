// Selection bar at the bottom edge, like a city-builder's: picture, name, role, a few key facts and actions for the
// selected building, estate, gate, road, street or shape. The side panel keeps the long details.
import { RESOURCE_INFO } from '../logic/resources';
import { EMPTY_CARGO, TRAFFIC_STYLE, lineageCaption, lineageOf, placesText } from '../logic/traffic';
import { lineName } from './cards/traffic';
import type { App } from '../app/app';
import { h, plural } from './dom';
import { icon } from './icons';
import { KIND_INFO } from '../logic/kinds';
import { kindThumbnails } from '../scene/thumbs';
import { LEVEL_NAME_CAP, areaLevel } from '../logic/areas';
import { shareCount } from '../logic/shared';
import { routeShapes } from '../logic/cargo';
import { SHAPE_KIND } from './cards/common';
import { flyToBox, flyToSel } from '../app/camera';
import { FLAG_LABEL, FLOW_TONE_LABEL, flowTone } from '../logic/flows';
import { flowTitle } from './cards/flow';
import { buildingBrief, toneWord } from '../logic/brief';

interface Bar { thumb: Node; kicker: string; name: string; facts: string[]; actions: [string, () => void, string?][] }

export class SelBar {
  el: HTMLElement;

  constructor(root: HTMLElement, private app: App) {
    this.el = h('section', { class: 'selbar', hidden: true, 'aria-label': 'Zaznaczony obiekt' });
    root.append(this.el);
  }

  render(): void {
    const bar = this.app.prefab.open || this.app.chronicle.shown
      // wide screens: the building's card beside the map says it all
      || (!this.app.compact && this.app.sel?.t === 'b' && this.app.panel.isOpen) ? null : this.content();
    this.el.hidden = !bar;
    document.body.classList.toggle('has-selbar', !!bar);
    if (!bar) return;
    this.el.replaceChildren(
      h('div', { class: 'sb-thumb' }, bar.thumb),
      h('div', { class: 'sb-main' }, h('div', { class: 'sb-kicker' }, bar.kicker), h('div', { class: 'sb-name', title: bar.name }, bar.name),
        h('ul', { class: 'sb-facts' }, ...bar.facts.map((f) => h('li', null, f)))),
      h('div', { class: 'sb-actions' }, ...bar.actions.map(([label, f, cls]) => h('button', { class: 'btn small ' + (cls ?? ''), type: 'button', onclick: f }, label)),
        this.app.questions.here() ? h('button', { class: 'btn small', type: 'button', title: 'Zapytaj Friday o ten element: sprawdzi to w plikach (Q)', onclick: () => this.app.questions.open() }, 'Zapytaj') : null,
        h('button', { class: 'btn small sb-ask prod-act', type: 'button', title: 'Napisz albo podyktuj, co Friday ma zrobić z tym miejscem (Z)', onclick: () => this.app.ask.open() }, 'Zgłoś do Friday')),
      h('button', { class: 'icon-btn sb-close', type: 'button', 'aria-label': 'Odznacz', title: 'Odznacz (Esc)', html: icon('close'), onclick: () => this.app.deselect() }));
  }

  private details(): void {
    this.app.panel.el.classList.remove('min');
    this.app.panel.el.querySelector<HTMLElement>('.p-body')?.focus?.();
  }

  /** Scroll the card to a section; sections folded under "Więcej" (or a "Pokaż wszystkie") are opened first. */
  private scrollPanel(title: string): void {
    this.details();
    const want = title.toLowerCase();
    const sec = [...this.app.panel.body.querySelectorAll('h3, h4, summary')].find((x) => (x.textContent ?? '').toLowerCase().replace(/^pokaż wszystkie: /, '').startsWith(want));
    if (!sec) return;
    for (let d = sec.closest('details'); d; d = d.parentElement?.closest('details') ?? null) d.open = true;
    sec.scrollIntoView({ block: 'start', behavior: this.app.reduced ? 'auto' : 'smooth' });
  }

  private icon(name: string): HTMLElement { return h('span', { class: 'sb-ico', html: icon(name) }); }

  private content(): Bar | null {
    const app = this.app, s = app.sel, idx = app.idx;
    if (!s || !idx) return null;
    switch (s.t) {
      case 'b': {
        const b = idx.building(s.id);
        if (!b) return null;
        const info = KIND_INFO[b.kind] ?? KIND_INFO.other;
        const src = kindThumbnails(app.stage.renderer).get(b.kind);
        const usedBy = (app.details.get(b.id)?.importsIn ?? []).map((x) => idx.building(x)).filter(Boolean);
        const brief = buildingBrief(b, app.world!.buildings);
        return {
          thumb: src ? h('img', { src, alt: '', width: '56', height: '56' }) : this.icon('area'),
          kicker: `${info.name} · ${info.role}`, name: b.name,
          // the verdict and its first reason, not raw metrics
          facts: [idx.tree.label(b.areaId) || (idx.cities.get(b.cityId)?.name ?? ''), brief.reasons[0] ?? toneWord(brief.tone),
            ...(b.shared ? [`wspólny: ${shareCount(b)} ${plural(shareCount(b), 'osiedle', 'osiedla', 'osiedli')}`] : [])],
          actions: [
            ...(app.codeAt?.buildingId === b.id ? [[`Kod: ${app.codeAt.name} :${app.codeAt.line}`, () => { const at = app.codeAt; if (at) void app.prefab.openAt(b.id, at.line); }, 'primary'] as [string, () => void, string]] : []),
            ['Wejdź do środka', () => void app.prefab.enter(b.id), app.codeAt?.buildingId === b.id ? '' : 'primary'],
            ['Pokaż użycia', () => {
              const pts = [b, ...usedBy].map((x) => x!);
              const areas = b.usedBy.map((a) => idx.area(a)?.rect).filter((r): r is NonNullable<typeof r> => !!r);
              const xs = [...pts.flatMap((p) => [p.x, p.x + p.w]), ...areas.flatMap((r) => [r.x, r.x + r.w])];
              const zs = [...pts.flatMap((p) => [p.z, p.z + p.d]), ...areas.flatMap((r) => [r.z, r.z + r.d])];
              flyToBox(app, Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs), 50);
              this.scrollPanel('← Używają go');
            }],
            ['Do poprawy', () => this.scrollPanel('Do poprawy')],
            ['Kod', () => { void app.prefab.enter(b.id).then(() => setTimeout(() => document.querySelector('.pf-code')?.scrollIntoView({ block: 'start' }), 700)); }],
          ],
        };
      }
      case 'a': {
        const a = idx.area(s.id);
        if (!a) return null;
        const kids = idx.tree.children(a.id).length;
        const parent = idx.area(a.parentId);
        return {
          thumb: this.icon('area'), kicker: `${LEVEL_NAME_CAP[areaLevel(a.depth)]}${a.central ? ' · centrum' : ''} · ${idx.cities.get(a.cityId)?.name ?? ''}`,
          name: a.name,
          facts: [a.path || a.name, `${a.buildings} ${plural(a.buildings, 'budynek', 'budynki', 'budynków')}`, kids ? `${kids} ${plural(kids, 'pod-osiedle', 'pod-osiedla', 'pod-osiedli')}` : 'bez pod-osiedli'],
          actions: [
            ['Pokaż całe', () => flyToSel(app, s), 'primary'],
            ...(parent ? [['Wyżej: ' + parent.name, () => app.select({ t: 'a', id: parent.id })] as [string, () => void]] : []),
            ...(app.move.available ? [['Przenieś', () => app.move.start(a.id), 'local-only'] as [string, () => void, string]] : []),
            ['Wspólne budynki', () => this.scrollPanel('Wspólne budynki')],
            ['Ładunki', () => this.scrollPanel('Ładunki')],
          ],
        };
      }
      case 'g': case 'ep': {
        const g = s.t === 'g' ? idx.gates.get(s.id) : idx.endpoints.get(s.id)?.gate;
        if (!g) return null;
        const calls = g.endpoints.reduce((n, e) => n + e.callers.length, 0);
        return { thumb: this.icon('gate'), kicker: 'Brama z budką celną · grupa endpointów', name: g.name,
          facts: [idx.cities.get(g.cityId)?.name ?? '', `${g.endpoints.length} ${plural(g.endpoints.length, 'furtka', 'furtki', 'furtek')}`, `${calls} wywołań`],
          actions: [['Furtki', () => this.scrollPanel('Furtki'), 'primary'], ['Obsługa', () => app.select({ t: 'b', id: g.buildingId })]] };
      }
      case 'rs': {
        const r = app.world!.resources.find((x) => x.id === s.id);
        if (!r) return null;
        const bypass = r.links.filter((l) => l.flags.includes('bypass')).length;
        return { thumb: this.icon('area'), kicker: `${RESOURCE_INFO[r.kind].place[0].toUpperCase() + RESOURCE_INFO[r.kind].place.slice(1)} · ${r.tech ?? r.kind}`, name: r.name,
          facts: [`${r.readers.length} czyta`, `${r.writers.length} pisze`, bypass ? `${bypass} na skróty` : `${r.links.length} ${plural(r.links.length, 'dzielnica', 'dzielnice', 'dzielnic')}`],
          actions: [['Pokaż', () => flyToSel(app, s), 'primary'], ['Kto używa', () => this.scrollPanel('Kto używa')]] };
      }
      case 'br': {
        const b = idx.bridges.get(s.id);
        if (!b) return null;
        return { thumb: this.icon('gate'), kicker: b.toCityId ? 'Most · kontrakty API przez rzekę' : 'Pomost · API bez wołających', name: b.name,
          facts: [`${b.gateIds.length} ${plural(b.gateIds.length, 'brama', 'bramy', 'bram')}`, `${b.routes} ${plural(b.routes, 'droga', 'drogi', 'dróg')}`],
          actions: [['Pokaż most', () => flyToSel(app, s), 'primary'], ...b.gateIds.slice(0, 3).map((id) => [idx.gates.get(id)?.name ?? id, () => app.select({ t: 'g', id })] as [string, () => void])] };
      }
      case 'r': {
        const r = idx.route(s.id), e = r && idx.endpoints.get(r.endpointId);
        if (!r) return null;
        const shapes = routeShapes(r).map((x) => idx.shapes.get(x)?.name ?? x);
        return { thumb: this.icon('road'), kicker: 'Droga przez bramę · wywołanie endpointu', name: e ? `${e.ep.method} ${e.ep.path}` : r.id,
          facts: [`od ${idx.building(r.fromBuildingId)?.name ?? '?'}`, `do ${idx.building(r.toBuildingId)?.name ?? '?'}`, shapes.length ? 'ładunek: ' + shapes.join(', ') : 'bez ładunku'],
          actions: [['Ładunek', () => this.scrollPanel('Ładunek'), 'primary'], ['Nadawca', () => app.select({ t: 'b', id: r.fromBuildingId })]] };
      }
      case 'st': {
        const roads = (s.ids ?? [s.id]).map((x) => idx.roads.get(x)).filter((x): x is NonNullable<typeof x> => !!x);
        if (!roads.length) return null;
        const cargo = [...new Set(roads.flatMap((r) => r.cargo ?? []))];
        const to = idx.building(roads[0].to), from = idx.building(roads[0].from);
        return { thumb: this.icon('street'), kicker: roads.length > 1 ? 'Ulica · zbiór importów' : 'Ulica · import',
          name: `${roads.length > 1 && new Set(roads.map((r) => r.from)).size > 1 ? idx.area(from?.areaId)?.name : from?.name} → ${roads.length > 1 && new Set(roads.map((r) => r.to)).size > 1 ? idx.area(to?.areaId)?.name : to?.name ?? '?'}`,
          facts: [`${cargo.length} ${plural(cargo.length, 'wspólny kształt', 'wspólne kształty', 'wspólnych kształtów')} danych`, cargo.slice(0, 3).map((c) => idx.shapes.get(c)?.name ?? c).join(', ') || 'same wywołania'],
          actions: [['Kształty danych', () => this.scrollPanel('Wspólne kształty'), 'primary'], ...(to ? [['Wejdź do ' + to.name, () => void app.prefab.enter(to.id)] as [string, () => void]] : []),
            ...(from && roads.length === 1 ? [['Importujący', () => app.select({ t: 'b', id: from.id })] as [string, () => void]] : [])] };
      }
      case 'fl': {
        const f = app.world!.flows.find((x) => x.id === s.id);
        if (!f) return null;
        return { thumb: this.icon('flow'), kicker: `Zależność · ${FLOW_TONE_LABEL[flowTone(f.flags)]}`, name: flowTitle(app, f),
          facts: [`${f.imports} ${plural(f.imports, 'import', 'importy', 'importów')}`, `${f.calls} ${plural(f.calls, 'wywołanie', 'wywołania', 'wywołań')}`,
            ...(f.flags.length ? [f.flags.map((x) => FLAG_LABEL[x]).join(', ')] : [])],
          actions: [
            ...(f.imports ? [['Pokaż ulice', () => app.showFlowStreets(f.id), 'primary'] as [string, () => void, string]] : []),
            ['Cała zależność', () => flyToSel(app, s)],
            ...(f.fromAreaId ? [['Z: ' + (idx.area(f.fromAreaId)?.name ?? '?'), () => app.select({ t: 'a', id: f.fromAreaId! })] as [string, () => void]] : []),
            ...(f.toAreaId ? [['Do: ' + (idx.area(f.toAreaId)?.name ?? '?'), () => app.select({ t: 'a', id: f.toAreaId! })] as [string, () => void]] : []),
          ] };
      }
      case 'tr': {
        const t = app.world!.traffic.find((x) => x.id === s.id);
        if (!t) return null;
        const cargo = t.cargo.map((c) => idx.shapes.get(c)?.name ?? c);
        return { thumb: this.icon('road'), kicker: `Ruch · ${TRAFFIC_STYLE[t.kind].label}`, name: lineName(app, t),
          facts: [placesText(t.count), cargo.length ? 'ładunek: ' + cargo.slice(0, 3).join(', ') : EMPTY_CARGO[t.kind].short],
          actions: [['Jedź za wozem', () => app.startFollow(t.id), 'primary'], ['Cała linia', () => flyToSel(app, s)]] };
      }
      case 'sh': {
        const sh = idx.shapes.get(s.id);
        if (!sh) return null;
        if (app.shown === 'ruch') {
          const l = lineageOf(app.world!.traffic, sh.id);
          return { thumb: this.icon(sh.kind), kicker: `Ruch · ${SHAPE_KIND[sh.kind] ?? sh.kind}`, name: sh.name, facts: [lineageCaption(sh.name, l).replace(/^[^:]*: /, '')],
            actions: [['Pokaż na mapie', () => flyToSel(app, s), 'primary'], ['W ruchu', () => this.scrollPanel('W ruchu')]] };
        }
        return { thumb: this.icon(sh.kind), kicker: `Ładunek · ${SHAPE_KIND[sh.kind] ?? sh.kind}`, name: sh.name,
          facts: [`${sh.fields.length} ${plural(sh.fields.length, 'pole', 'pola', 'pól')}`, `${sh.users.length} ${plural(sh.users.length, 'użytkownik', 'użytkowników', 'użytkowników')}`],
          actions: [['Pokaż na mapie', () => flyToSel(app, s), 'primary'], ['Pola', () => this.scrollPanel('Pola')]] };
      }
      default: return null;
    }
  }
}
