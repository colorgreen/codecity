// DOM of the prefab view: the turntable in the middle, the inside of the file around it (props, exports, functions,
// who uses it grouped by estate, what it uses, cargo) and a code excerpt. For a shared building this is where its
// central nature shows: one definition and every place that uses it.
import type { App } from '../app/app';
import type { PrefabController } from '../app/prefab';
import { h, num, plural } from './dom';
import { KIND_INFO } from '../logic/kinds';
import { KIND_COLORS, toCss } from '../logic/lens';
import { PrefabViewer } from '../scene/prefabViewer';
import { fieldTable, shapeChip } from './cards/common';
import { excerpt } from './cards/event';
import { groupImporters, shareCount } from '../logic/shared';
import { LEVEL_NAME, areaLevel } from '../logic/areas';

const EXPORT: Record<string, string> = { component: 'komponent', function: 'funkcja', class: 'klasa', const: 'stała', type: 'typ' };

export class PrefabView {
  el: HTMLElement;
  private head: HTMLElement;
  private left: HTMLElement;
  private right: HTMLElement;
  private code: HTMLElement;
  private banner: HTMLElement;
  private viewer: PrefabViewer;
  private shownId: string | null = null;
  visible = false;

  constructor(root: HTMLElement, private app: App, private ctl: PrefabController) {
    this.viewer = new PrefabViewer(() => app.reduced, () => app.input.invert);
    this.head = h('header', { class: 'pf-head' });
    this.left = h('div', { class: 'pf-col pf-left' });
    this.right = h('div', { class: 'pf-col pf-right' });
    this.code = h('div', { class: 'pf-code' });
    this.banner = h('div', { class: 'pf-banner' });
    const model = h('div', { class: 'pf-model' }, this.viewer.canvas, h('p', { class: 'pf-hint muted small' }, 'Przeciągnij, żeby obrócić · kółko: przybliż'), this.banner);
    this.el = h('section', { class: 'prefab', hidden: true, role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Wnętrze budynku' },
      this.head, h('div', { class: 'pf-body' }, this.left, model, this.right, this.code));
    root.append(this.el);
  }

  show(id: string): void {
    const b = this.app.idx?.building(id);
    if (!b) return;
    this.visible = true;
    this.el.hidden = false;
    document.body.classList.add('in-prefab');
    if (this.shownId !== id) {
      this.shownId = id;
      this.viewer.show(b.kind, b.shared, this.app.theme.name === 'night');
      this.el.querySelector('.pf-body')!.scrollTop = 0;
    }
    this.render();
    (this.head.querySelector('.pf-exit') as HTMLElement | null)?.focus({ preventScroll: true });
  }

  hide(): void {
    this.visible = false;
    this.shownId = null;
    this.el.hidden = true;
    this.viewer.hide();
    document.body.classList.remove('in-prefab');
  }

  render(): void {
    if (!this.visible || !this.shownId) return;
    const app = this.app, idx = app.idx!, id = this.shownId, b = idx.building(id);
    if (!b) return;
    const det = app.details.get(id);
    const info = KIND_INFO[b.kind] ?? KIND_INFO.other;
    const toMap = (sel: Parameters<PrefabController['exit']>[0]) => () => this.ctl.exit(sel);
    const btn = (label: string, f: () => void, cls = '', title = label) => h('button', { class: 'btn ' + cls, type: 'button', title, onclick: f }, label);
    this.head.replaceChildren(
      h('div', { class: 'pf-titles' },
        h('div', { class: 'p-kicker' }, h('span', { class: 'sw', style: `background:${toCss(KIND_COLORS[b.kind] ?? KIND_COLORS.other)}` }), `Wnętrze · ${info.name} · ${info.role}`),
        h('h2', { class: 'pf-title' }, b.name), h('p', { class: 'mono muted pf-path' }, b.path)),
      h('div', { class: 'pf-actions' }, btn('Pokaż na mapie', toMap({ t: 'b', id }), '', 'Wyjdź i pokaż budynek na mapie'),
        btn('Wyjdź', () => this.ctl.exit(), 'primary pf-exit', 'Wyjdź do miejsca, z którego wszedłeś (Esc)')));
    const n = shareCount(b);
    this.banner.replaceChildren(...(b.shared ? [h('b', null, 'Budynek współdzielony'),
      h('span', null, ` · jedna definicja, używana w ${n} ${plural(n, 'osiedlu', 'osiedlach', 'osiedlach')}`)] : [
      h('span', { class: 'muted' }, `${num(b.nloc)} linii · ${num(b.functions)} ${plural(b.functions, 'funkcja', 'funkcje', 'funkcji')} · maks. CC ${b.maxCc}`)]));
    this.banner.classList.toggle('shared', b.shared);
    const sec = (title: string, ...c: (Node | string | null)[]) => h('section', { class: 'pf-sec' }, h('h3', null, title), ...c);
    const empty = (t: string) => h('p', { class: 'muted' }, t);
    if (!det) {
      this.left.replaceChildren(empty('Wczytuję wnętrze…'));
      this.right.replaceChildren();
      this.code.replaceChildren();
      return;
    }
    const keep = [this.left.scrollTop, this.right.scrollTop];
    const fns = [...det.functions].sort((a, z) => z.cc - a.cc);
    this.left.replaceChildren(
      sec(`Właściwości (${det.props.length})`, det.props.length ? h('table', { class: 'fields props' }, h('tbody', null, ...det.props.map((p) => h('tr', null,
        h('td', { class: 'mono' }, p.name, p.optional ? h('span', { class: 'opt', title: 'opcjonalna' }, '?') : null),
        h('td', { class: 'mono muted' }, p.type), h('td', { class: 'small muted' }, p.optional ? 'opcjonalna' : 'wymagana'))))) : empty('brak właściwości lub parametrów')),
      sec(`Eksporty (${det.exports.length})`, det.exports.length ? h('ul', { class: 'links' }, ...det.exports.map((e) =>
        h('li', null, h('span', { class: 'chip' }, EXPORT[e.kind] ?? e.kind), ' ', h('span', { class: 'mono' }, e.name), h('span', { class: 'muted' }, ' :' + e.line)))) : empty('nic nie eksportuje')),
      sec(`Funkcje (${det.functions.length})`, fns.length ? h('table', { class: 'fields fns' }, h('tbody', null, ...fns.slice(0, 40).map((f) =>
        h('tr', { class: f.cc > 10 ? 'hot' : '' }, h('td', { class: 'mono' }, f.name), h('td', { class: 'num', title: 'złożoność cyklomatyczna' }, 'CC ' + f.cc),
          h('td', { class: 'num muted' }, `${f.nloc} l.`), h('td', { class: 'num muted' }, ':' + f.line))))) : empty('brak funkcji')));
    const groups = [...groupImporters(det.importsIn, idx.areaOf)];
    const crumb = (aid: string) => idx.tree.label(aid) || 'poza osiedlem';
    this.right.replaceChildren(
      sec(`Używany przez (${det.importsIn.length})`, groups.length ? h('ul', { class: 'pf-groups' }, ...groups.map(([aid, list]) => h('li', null,
        h('button', { class: 'link area-link', type: 'button', title: 'Wyjdź i leć do osiedla', onclick: toMap({ t: 'a', id: aid }) },
          crumb(aid), aid === b.areaId ? ' (to samo osiedle)' : ''),
        h('span', { class: 'muted small' }, ` · ${LEVEL_NAME[areaLevel(idx.area(aid)?.depth ?? 0)]}`),
        h('ul', { class: 'links' }, ...list.map((u) => h('li', null, h('button', { class: 'link path', type: 'button', title: 'Wyjdź i leć do budynku', onclick: toMap({ t: 'b', id: u }) },
          idx.building(u)?.name ?? u))))))) : empty('nikt go nie importuje')),
      sec(`Używa (${det.importsOut.length})`, det.importsOut.length ? h('ul', { class: 'links' }, ...det.importsOut.map((u) => h('li', null,
        h('button', { class: 'link path', type: 'button', title: 'Wejdź do tego budynku', onclick: () => void this.ctl.enter(u) }, idx.building(u)?.path ?? u)))) : empty('niczego nie importuje')),
      sec(`Ładunki (${det.shapes.length})`, det.shapes.length ? h('div', { class: 'cargo-list' }, ...det.shapes.map((sid) => {
        const s = idx.shapes.get(sid);
        if (!s) return h('p', { class: 'muted' }, sid);
        return h('div', { class: 'cargo shape-' + s.kind }, h('h4', null,
          h('button', { class: 'link', type: 'button', title: 'Wyjdź i pokaż ładunek na mapie', onclick: toMap({ t: 'sh', id: sid }) }, s.name), ' ', shapeChip(s.kind)), fieldTable(s));
      })) : empty('nie używa kształtów danych')));
    [this.left.scrollTop, this.right.scrollTop] = keep;
    const line = det.exports[0]?.line ?? det.functions[0]?.line ?? 1;
    this.code.replaceChildren(sec(`Kod · ${b.name}`, excerpt(app, b.path, line, 12)));
  }
}
