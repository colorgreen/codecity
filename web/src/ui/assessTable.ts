// The table of an assessment (docs/contract.md "Refactor assessments"): one row per responsibility, its size (the parts
// unfold), whether it belongs here and why; under it `more`, the actions that follow from that. Used in the window; the
// building card shows the short form without parts and actions.
import { FIT_PL, PARTS_PL, type AssessData, type AssessKind, type Fit, type Responsibility } from '../logic/assess';
import { h, plural } from './dom';

export const fitTag = (fit: Fit | null): HTMLElement => fit ? h('span', { class: 'as-tag ' + (fit === 'stay' ? 'ok' : 'warn') }, FIT_PL[fit]) : h('span', { class: 'muted' }, '–');

function size(d: AssessData, r: Responsibility, kind: AssessKind, unfold: boolean): HTMLElement {
  const parts = d.matrix.filter((m) => m.responsibilities.includes(r.id));
  // `nloc` leaves out the parts that serve several responsibilities
  const mixed = parts.some((m) => m.responsibilities.length > 1);
  const say = [parts.length ? `${parts.length} ${plural(parts.length, ...PARTS_PL[kind])}` : '–', r.nloc ? `${r.nloc} ${plural(r.nloc, 'linia', 'linie', 'linii')}${mixed ? ' + wspólne' : ''}` : ''].filter(Boolean).join(', ');
  if (!unfold || !parts.length) return h('span', { class: 'small' }, say);
  return h('details', null, h('summary', { class: 'small' }, say), h('ul', { class: 'as-parts' }, ...parts.map((m) =>
    h('li', { title: m.evidence || null }, h('span', { class: 'mono' }, m.name), h('span', { class: 'muted' }, [m.line !== null ? ` · linia ${m.line}` : '', m.cc !== null ? ` · złożoność ${m.cc}` : '', m.responsibilities.length > 1 ? ' · miesza kilka' : ''].join(''))))));
}

/** `more`: what stands under a responsibility (its options), null for nothing. Without it the short form. */
export function responsibilityTable(d: AssessData, kind: AssessKind, more?: (r: Responsibility) => HTMLElement | null): HTMLElement {
  const full = !!more, loose = d.matrix.filter((m) => !m.responsibilities.length);
  return h('div', null,
    h('table', { class: 'as-resp', 'aria-label': 'Odpowiedzialności' },
      h('thead', null, h('tr', null, h('th', null, 'Odpowiedzialność'), h('th', null, 'Rozmiar'), h('th', null, 'Ocena'))),
      ...d.responsibilities.map((r) => {
        const under = more?.(r) ?? null;
        return h('tbody', null,
          h('tr', null, h('td', { title: full ? null : r.description }, h('b', null, r.name), full && r.description ? h('div', { class: 'small muted' }, r.description) : null),
            h('td', null, size(d, r, kind, full)),
            h('td', null, fitTag(r.fit), full && r.reason ? h('div', { class: 'small' }, r.reason) : null)),
          under ? h('tr', { class: 'as-under' }, h('td', { colspan: 3 }, under)) : null);
      })),
    full && loose.length ? h('p', { class: 'small muted' }, 'Nieprzypisane: ', h('span', { class: 'mono' }, loose.map((m) => m.name).join(', '))) : null);
}
