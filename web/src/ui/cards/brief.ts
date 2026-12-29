// The shared shape of a card: a one-line verdict, at most three reasons, the actions, and one collapsed "Więcej" at
// the bottom with everything else. Lists show their top three by default; the full list lives in "Więcej".
import type { App } from '../../app/app';
import { h } from '../dom';
import { openAssessDialog } from '../assessDialog';
import type { AssessElement } from '../../logic/assess';
import { MAX_REASONS, TOP, topN, type Tone } from '../../logic/brief';

/** What it is and its state, in one line. */
export function verdict(text: string | (Node | string)[], tone: Tone = 'info', lead?: Node | null): HTMLElement {
  return h('div', { class: 'verdict v-' + tone }, lead ?? null, ...(Array.isArray(text) ? text : [text]));
}

/** Up to three reasons (the numbers behind the state). */
export function reasons(list: (string | Node | null | undefined | false)[]): HTMLElement | null {
  const items = list.filter((x): x is string | Node => !!x).slice(0, MAX_REASONS);
  return items.length ? h('ul', { class: 'reasons' }, ...items.map((x) => h('li', null, x))) : null;
}

/** The card's actions: always visible. */
export function actions(...btns: (Node | null | undefined | false)[]): HTMLElement | null {
  const items = btns.filter((x): x is Node => !!x);
  return items.length ? h('div', { class: 'row-btns card-actions' }, ...items) : null;
}

/** "Zgłoś do Friday" for what the card shows (the window takes the selection as its context). */
export function askButton(app: App): HTMLButtonElement {
  const b = button('Zgłoś do Friday', () => app.ask.open(), { title: 'Napisz albo podyktuj, co Friday ma zrobić z tym miejscem (Z)' });
  b.classList.add('prod-act');
  return b;
}

/** "Oceń refaktor" of a file, or of one data shape in it; nothing where assessments are switched off. */
export function assessButton(app: App, path: string, only?: AssessElement): HTMLButtonElement | null {
  if (!app.source.assessOrder || !app.projects.find((p) => p.key === app.key)?.assess) return null;
  return button('Oceń refaktor', () => void openAssessDialog(app, path, only), { title: 'AI we Friday ocenia odpowiedzialności i proponuje opcje: rozbicie, strategię, inną domenę' });
}

export function button(label: string, onclick: () => void, opts: { primary?: boolean; title?: string; disabled?: boolean; icon?: string } = {}): HTMLButtonElement {
  return h('button', { class: 'btn' + (opts.primary ? ' primary' : ''), type: 'button', title: opts.title, disabled: opts.disabled, onclick }, label);
}

// a row renderer may return its own <li> (changeRow, eventRow); anything else gets wrapped in one
const row = (n: Node): Node => ((n as Element).tagName === 'LI' ? n : h('li', null, n));

/** The top items of a list (say which: "największe", "najnowsze"...), with the total when some stay hidden. */
export function topList<T>(title: string, items: readonly T[], render: (t: T) => Node, opts: { n?: number; score?: (t: T) => number; which?: string; cls?: string } = {}): HTMLElement | null {
  if (!items.length) return null;
  const { top, total, hidden } = topN(items, opts.n ?? TOP, opts.score);
  const head = hidden ? `${title}: ${opts.which ?? 'pierwsze'} ${top.length} z ${total}` : `${title} (${total})`;
  return h('div', { class: 'top-list' }, h('h4', null, head), h('ul', { class: opts.cls ?? 'links' }, ...top.map((t) => row(render(t)))));
}

/** The whole list, folded ("Pokaż wszystkie (N)"), for "Więcej"; null when the top already showed everything. */
export function allList<T>(title: string, items: readonly T[], render: (t: T) => Node, shownTop = TOP, cap = 200, cls = 'links'): HTMLElement | null {
  if (items.length <= shownTop) return null;
  return h('details', { class: 'all-list', 'data-k': 'all:' + title }, h('summary', null, `Pokaż wszystkie: ${title.toLowerCase()} (${items.length})`),
    h('ul', { class: cls }, ...items.slice(0, cap).map((t) => row(render(t))),
      items.length > cap ? h('li', { class: 'muted' }, `i ${items.length - cap} więcej`) : null));
}

/** One collapsed "Więcej" at the bottom of a card (null when it would be empty). */
export function more(...content: (Node | null | undefined | false)[]): HTMLElement | null {
  const items = content.filter((x): x is Node => !!x);
  if (!items.length) return null;
  return h('details', { class: 'more', 'data-k': 'more' }, h('summary', null, 'Więcej'), h('div', { class: 'more-body' }, ...items));
}

/** A small titled group inside "Więcej". */
export function group(title: string, ...content: (Node | string | null | undefined | false)[]): HTMLElement | null {
  const items = content.filter((x): x is Node | string => !!x);
  return items.length ? h('div', { class: 'm-group' }, h('h4', null, title), ...items) : null;
}
