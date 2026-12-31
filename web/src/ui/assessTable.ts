// The responsibility matrix of an assessment (docs/contract.md "Refactor assessments"): one block per responsibility with
// its verdict and why, the functions it is made of (each opens the code at its line) and the actions that follow. Nothing
// unfolds: what does not fit is in a tooltip. The building card shows the short form, a table without parts and actions.
import { FIT_PL, PARTS_PL, type AssessData, type AssessKind, type Fit, type Responsibility } from '../logic/assess';
import { h, plural } from './dom';
import { withTip } from './tooltip';

export const fitTag = (fit: Fit | null): HTMLElement => fit ? h('span', { class: 'as-tag ' + (fit === 'stay' ? 'ok' : 'warn') }, FIT_PL[fit]) : h('span', { class: 'muted' }, '–');

type Part = AssessData['matrix'][number];
const partsOf = (d: AssessData, r: Responsibility): Part[] => d.matrix.filter((m) => m.responsibilities.includes(r.id));

function sizeText(d: AssessData, r: Responsibility, kind: AssessKind): string {
  const parts = partsOf(d, r);
  // `nloc` leaves out the parts that serve several responsibilities
  const mixed = parts.some((m) => m.responsibilities.length > 1);
  return [parts.length ? `${parts.length} ${plural(parts.length, ...PARTS_PL[kind])}` : '–', r.nloc ? `${r.nloc} ${plural(r.nloc, 'linia', 'linie', 'linii')}${mixed ? ' + wspólne' : ''}` : ''].filter(Boolean).join(', ');
}

/** The short form on the building card. */
export function responsibilityTable(d: AssessData, kind: AssessKind): HTMLElement {
  return h('table', { class: 'as-resp', 'aria-label': 'Odpowiedzialności' },
    h('thead', null, h('tr', null, h('th', null, 'Odpowiedzialność'), h('th', null, 'Rozmiar'), h('th', null, 'Ocena'))),
    h('tbody', null, ...d.responsibilities.map((r) => h('tr', null, h('td', { title: r.description }, h('b', null, r.name)),
      h('td', null, h('span', { class: 'small' }, sizeText(d, r, kind))), h('td', null, fitTag(r.fit))))));
}

/** "linia 2230" as a button that opens the code there. */
export const lineLink = (line: number, open: (line: number) => void, label = `linia ${line}`): HTMLElement =>
  h('button', { class: 'link as-line', type: 'button', title: `Pokaż kod: linia ${line}`, onclick: () => open(line) }, label);
/** "linie 12, 40": each its own link; nothing for an empty list. */
export const lineLinks = (lines: number[], open: (line: number) => void): (Node | string)[] =>
  lines.length ? [lines.length > 1 ? 'linie ' : '', ...lines.flatMap((n, i) => [i ? ', ' : '', lineLink(n, open, lines.length > 1 ? String(n) : undefined)])] : [];

const PARTS_SHOWN = 6;
const partText = (m: Part): string => [m.line !== null ? `linia ${m.line}` : '', m.cc !== null ? `złożoność ${m.cc}` : '', m.responsibilities.length > 1 ? 'miesza kilka odpowiedzialności' : ''].filter(Boolean).join(' · ');

function partChips(parts: Part[], open: (line: number) => void): HTMLElement {
  const chip = (m: Part) => {
    const cls = 'chip mono as-part' + (m.responsibilities.length > 1 ? ' mixed' : '');
    const el = m.line !== null ? h('button', { class: cls, type: 'button', 'aria-label': `${m.name}: pokaż kod, linia ${m.line}`, onclick: () => open(m.line!) }, m.name) : h('span', { class: cls }, m.name);
    return withTip(el, () => [h('b', { class: 'mono' }, m.name), h('p', { class: 'muted' }, partText(m)), m.evidence ? h('p', null, m.evidence) : null]);
  };
  // the most tangled first: they are what the verdict is about
  const sorted = [...parts].sort((a, b) => (b.cc ?? 0) - (a.cc ?? 0)), rest = sorted.slice(PARTS_SHOWN);
  return h('div', { class: 'as-chips' }, ...sorted.slice(0, PARTS_SHOWN).map(chip), rest.length ? withTip(h('button', { class: 'chip as-part', type: 'button' }, `+${rest.length}`),
    () => [h('ul', { class: 'as-tip-parts' }, ...rest.map((m) => h('li', null, m.line !== null ? lineLink(m.line, open, m.name) : m.name, h('span', { class: 'muted' }, ` · ${partText(m)}`))))]) : null);
}

/** The matrix of the window; `more`: the actions under a responsibility, null for none. */
export function responsibilityMatrix(d: AssessData, kind: AssessKind, open: (line: number) => void, more: (r: Responsibility) => HTMLElement | null): HTMLElement {
  const loose = d.matrix.filter((m) => !m.responsibilities.length);
  return h('div', { class: 'as-matrix' }, ...d.responsibilities.map((r) => h('section', { class: 'as-row fit-' + (r.fit ?? 'none') },
    h('div', { class: 'as-row-l' }, h('h3', null, r.name), r.description ? h('p', { class: 'small muted' }, r.description) : null,
      h('p', { class: 'small muted' }, sizeText(d, r, kind)), partChips(partsOf(d, r), open)),
    h('div', { class: 'as-row-r' }, r.fit || r.reason ? h('p', null, r.fit ? fitTag(r.fit) : null, r.reason ? ' ' + r.reason : null) : null, more(r)))),
  loose.length ? h('section', { class: 'as-row' }, h('div', { class: 'as-row-l' }, h('h3', null, 'Nieprzypisane'), partChips(loose, open)), h('div', { class: 'as-row-r' })) : null);
}
