// Small building blocks shared by the cards.
import type { App } from '../../app/app';
import { keyFields } from '../../logic/brief';
import { h } from '../dom';
import { link } from '../panel';
import type { Change, Shape, ShapeKind } from '../../types';
import { LEVEL_NAME, areaLevel } from '../../logic/areas';
import { CHANGE_STYLE, SHOWN, changeCounts, shownStatus } from '../../logic/changes';
import { flyToBox } from '../../app/camera';

export function bLink(app: App, id: string | null | undefined, label?: string): HTMLElement {
  const b = app.idx!.building(id);
  if (!b) return h('span', { class: 'muted' }, label ?? id ?? '–');
  return link(label ?? b.path, () => app.select({ t: 'b', id: b.id }), b.path, 'path');
}

/** Link to an estate, labelled with its breadcrumb. */
export function aLink(app: App, id: string | null | undefined, label?: string): HTMLElement {
  const a = app.idx!.area(id);
  if (!a) return h('span', { class: 'muted' }, label ?? 'poza osiedlem');
  return link(label ?? app.idx!.tree.label(a.id), () => app.select({ t: 'a', id: a.id }), `${LEVEL_NAME[areaLevel(a.depth)]} ${a.path}`, 'area-link');
}

export function linkList(app: App, ids: string[], empty = 'brak'): HTMLElement {
  if (!ids.length) return h('p', { class: 'muted' }, empty);
  return h('ul', { class: 'links' }, ...ids.map((id) => h('li', null, bLink(app, id))));
}

export const SHAPE_KIND: Record<ShapeKind, string> = { entity: 'encja', schema: 'schemat', type: 'typ' };
export const SHAPE_ICON: Record<ShapeKind, string> = { entity: 'entity', schema: 'schema', type: 'type' };

export function shapeChip(kind: ShapeKind): HTMLElement { return h('span', { class: 'chip shape-' + kind }, SHAPE_KIND[kind] ?? kind); }

/** Fields of a shape: name, type, optional, key flags. */
export function fieldTable(s: Pick<Shape, 'fields'> & { kind?: ShapeKind }): HTMLElement {
  if (!s.fields.length) return h('p', { class: 'muted small' }, s.kind === 'type' ? 'alias, unia albo typ bez pól' : 'brak pól');
  return h('table', { class: 'fields' }, h('tbody', null, ...s.fields.map((f) => h('tr', null,
    h('td', { class: 'mono' }, f.name, f.optional ? h('span', { class: 'opt', title: 'opcjonalne' }, '?') : null),
    h('td', { class: 'mono muted' }, f.type),
    h('td', { class: 'keys-col' }, f.pk ? h('span', { class: 'chip ok', title: 'klucz główny' }, 'PK') : null,
      f.fk ? h('span', { class: 'chip', title: 'klucz obcy' }, 'FK → ' + f.fk) : null)))));
}

/** "12 pól · klucze: id, order_id": a field list in one line, the whole table folded under it. */
export function fieldsBrief(s: Pick<Shape, 'fields' | 'id'> & { kind?: ShapeKind }): HTMLElement {
  if (!s.fields.length) return h('p', { class: 'muted small' }, s.kind === 'type' ? 'alias, unia albo typ bez pól' : 'brak pól');
  const keys = keyFields(s.fields);
  const hasKeys = s.fields.some((f) => f.pk || f.fk);
  return h('details', { class: 'all-list fields-brief', 'data-k': 'fields:' + s.id },
    h('summary', null, `${s.fields.length} ${s.fields.length === 1 ? 'pole' : s.fields.length % 10 >= 2 && s.fields.length % 10 <= 4 && (s.fields.length % 100 < 12 || s.fields.length % 100 > 14) ? 'pola' : 'pól'}`,
      h('span', { class: 'muted' }, ` · ${hasKeys ? 'klucze' : 'np.'}: ${keys.map((f) => f.name).join(', ')}`)),
    fieldTable(s));
}

/** A shape as a block: name (link to its card), kind and its fields in one line (the table folded). `role` labels it. */
export function shapeBlock(app: App, id: string | null, role?: string): HTMLElement {
  if (!id) return h('div', { class: 'cargo empty' }, role ? h('h4', null, role) : null, h('p', { class: 'muted' }, 'bez ładunku'));
  const s = app.idx!.shapes.get(id);
  if (!s) return h('div', { class: 'cargo' }, role ? h('h4', null, role) : null, h('p', { class: 'muted' }, id));
  return h('div', { class: 'cargo shape-' + s.kind },
    h('h4', null, role ? role + ': ' : '', link(s.name, () => app.select({ t: 'sh', id: s.id }), 'Karta ładunku ' + s.name), ' ', shapeChip(s.kind)),
    fieldsBrief(s));
}

/** A compact list of shapes as links with their kind. */
export function shapeLinks(app: App, ids: string[], empty = 'brak ładunków'): HTMLElement {
  if (!ids.length) return h('p', { class: 'muted' }, empty);
  return h('ul', { class: 'links shape-links' }, ...ids.map((id) => {
    const s = app.idx!.shapes.get(id);
    return h('li', null, s ? shapeChip(s.kind) : null, ' ', link(s?.name ?? id, () => app.select({ t: 'sh', id }), s ? `${s.name} (${s.fields.length} pól)` : id));
  }));
}

/** A round badge in the change's colour with its icon (colour is never the only cue). */
export function changeDot(status: Change['status']): HTMLElement {
  const st = CHANGE_STYLE[shownStatus(status)];
  return h('span', { class: 'ch-dot', style: `--ch:${st.css}`, title: st.label, 'aria-hidden': 'true' }, st.icon);
}

/** Counts of the four change colours, as a compact legend. */
export function changeLegend(changes: Change[]): HTMLElement {
  const n = changeCounts(changes);
  return h('ul', { class: 'ch-legend', 'aria-label': 'Kolory zmian' }, ...SHOWN.map((s) => h('li', { class: n[s] ? '' : 'zero', title: `${CHANGE_STYLE[s].plural}: ${n[s]}` },
    changeDot(s), h('span', { class: 'lg-l' }, `${CHANGE_STYLE[s].plural} `), h('b', null, String(n[s])))));
}

export function changeRow(app: App, c: Change): HTMLElement {
  const b = c.buildingId ? app.idx!.building(c.buildingId) : undefined;
  const where = b ?? c.site;
  // clicking a change flies to its building, or to its ghost on the provisional lot
  const go = () => {
    if (b) { app.select({ t: 'b', id: b.id }); return; }
    if (c.site) flyToBox(app, c.site.x - 10, c.site.z - 10, c.site.x + c.site.w + 10, c.site.z + c.site.d + 10, 45);
  };
  return h('li', { class: 'change st-' + c.status },
    changeDot(c.status), ' ', h('span', { class: 'chip' }, CHANGE_STYLE[shownStatus(c.status)].label), ' ',
    where ? link(c.path, go, b ? b.path : 'Pokaż miejsce na mapie', 'path') : h('span', { class: 'mono' }, c.path),
    c.from ? h('div', { class: 'muted small mono' }, 'z: ' + c.from) : null,
    !b && c.site ? h('div', { class: 'muted small' }, c.status === 'deleted' ? 'duch budynku: stał tutaj' : 'duch budynku: tymczasowa działka') : null,
    ' ', c.additions !== null ? h('span', { class: 'add' }, '+' + c.additions) : null,
    ' ', c.deletions !== null ? h('span', { class: 'del' }, '−' + c.deletions) : null,
    c.shapeIds?.length ? h('div', { class: 'cargo-change' }, h('span', { class: 'muted small' }, 'ładunki: '), ...c.shapeIds.map((id) => {
      const s = app.idx!.shapes.get(id);
      return h('span', null, s ? shapeChip(s.kind) : null, ' ', link(s?.name ?? id, () => app.select({ t: 'sh', id })), ' ');
    })) : null);
}

export function methodChip(m: string): HTMLElement { return h('span', { class: 'method m-' + m.toLowerCase() }, m); }
