// Small building blocks shared by the cards.
import type { App } from '../../app/app';
import { h } from '../dom';
import { link } from '../panel';
import type { Change } from '../../types';

export function bLink(app: App, id: string | null | undefined, label?: string): HTMLElement {
  const b = app.idx!.building(id);
  if (!b) return h('span', { class: 'muted' }, label ?? id ?? '–');
  return link(label ?? b.path, () => app.select({ t: 'b', id: b.id }), b.path, 'path');
}

export function linkList(app: App, ids: string[], empty = 'brak'): HTMLElement {
  if (!ids.length) return h('p', { class: 'muted' }, empty);
  return h('ul', { class: 'links' }, ...ids.map((id) => h('li', null, bLink(app, id))));
}

export function schemaBlock(app: App, id: string | null, role: string): HTMLElement {
  if (!id) return h('div', { class: 'cargo empty' }, h('h4', null, role), h('p', { class: 'muted' }, 'bez ładunku'));
  const s = app.idx!.schemas.get(id);
  if (!s) return h('div', { class: 'cargo' }, h('h4', null, role), h('p', { class: 'muted' }, id));
  return h('div', { class: 'cargo' },
    h('h4', null, role, ': ', link(s.name, () => app.select({ t: 'sc', id: s.id }), 'Pokaż schemat ' + s.name)),
    h('table', { class: 'fields' }, h('tbody', null, ...s.fields.map((f) => h('tr', null,
      h('td', { class: 'mono' }, f.name + (f.optional ? '?' : '')), h('td', { class: 'mono muted' }, f.type))))));
}

const STATUS: Record<Change['status'], string> = { added: 'nowy', modified: 'zmieniony', deleted: 'usunięty', renamed: 'przeniesiony', unknown: 'zmiana' };

export function changeRow(app: App, c: Change): HTMLElement {
  return h('li', { class: 'change st-' + c.status },
    h('span', { class: 'chip' }, STATUS[c.status]), ' ',
    c.buildingId && app.idx!.building(c.buildingId) ? bLink(app, c.buildingId, c.path) : h('span', { class: 'mono' }, c.path),
    ' ', c.additions !== null ? h('span', { class: 'add' }, '+' + c.additions) : null,
    ' ', c.deletions !== null ? h('span', { class: 'del' }, '−' + c.deletions) : null);
}

export function methodChip(m: string): HTMLElement { return h('span', { class: 'method m-' + m.toLowerCase() }, m); }
