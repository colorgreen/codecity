// "Zależności" on the card of a building or an estate: two groups switched on and off with checkboxes, each drawn on
// the map in its own colour and pattern with arrows (scene/streets.ts): "Zależy od" (what it imports, solid) and
// "Używają go" (who imports it, dashed); "Implementuje / Implementacje" (ui/cards/abstraction.ts) only where the
// selection declares or implements an abstraction (an implementation's import of it is no "Używają go").
import type { App } from '../../app/app';
import { h, plural } from '../dom';
import { link } from '../panel';
import { toCss } from '../../logic/lens';
import { STREET_COL } from '../../scene/streets';
import { DEP_GROUPS, depGroups, type DepGroup } from '../../logic/deps';
import { depContext, streetRequest } from '../../app/sceneSync';
import { withoutImplRoads } from '../../logic/abstractions';
import { implRow } from './abstraction';

const SHOWN_NAMES = 3;

/** The look of a group on the map: its colour, solid or dashed, with an arrowhead. */
export function depSwatch(app: App, id: 'out' | 'in' | 'internal'): HTMLElement {
  const c = id === 'internal' ? STREET_COL.internal : app.theme.street[id === 'out' ? 0 : 1];
  return h('span', { class: 'dep-sw dep-sw-' + id, 'aria-hidden': 'true', style: `--c:${toCss(c)}` });
}

export function depBlock(app: App, ctx: { t: 'b' | 'a'; id: string }): HTMLElement | null {
  // the town after a proposal has no streets of its own on the server
  if (app.hypothetical) return null;
  const idx = app.idx!, dctx = depContext(app, ctx)!;
  const req = streetRequest(app);
  const ready = !!req && app.streetContext?.t === ctx.t && app.streetContext.id === ctx.id && app.streetLoader.key === req.key && app.streetLoader.value !== null;
  const road = (id: string) => idx.roads.get(id);
  const groups = ready ? depGroups(dctx, withoutImplRoads(app.streetLoader.value!, road, idx.abs), road, idx.areaOf) : null;
  // "Wewnątrz osiedla" only for an estate: its count is of imports (both ends are its own files)
  const rows: HTMLElement[] = DEP_GROUPS.filter((g) => !g.hidden && g.id !== 'impl' && (g.id !== 'internal' || ctx.t === 'a')).map((g) => {
    const id = g.id as Exclude<DepGroup, 'impl'>;
    const sum = groups?.[id];
    const n = sum ? (id === 'internal' ? sum.imports : sum.buildings.length) : null;
    const box = h('input', { type: 'checkbox', checked: app.depShow[id], 'aria-describedby': `dep-h-${id}`,
      onchange: (e: Event) => {
        app.setDepShown(id, (e.target as HTMLInputElement).checked);
        // the card is drawn again: keep the keyboard on the same switch
        requestAnimationFrame(() => document.querySelector<HTMLInputElement>(`.panel .dep-${id} input`)?.focus({ preventScroll: true }));
      } });
    const names = sum && id !== 'internal' && sum.buildings.length ? h('span', { class: 'dep-names small' },
      ...sum.buildings.slice(0, SHOWN_NAMES).flatMap((bid, i) => [i ? ', ' : '', link(idx.building(bid)?.name ?? bid, () => app.select({ t: 'b', id: bid }), idx.building(bid)?.path)]),
      sum.buildings.length > SHOWN_NAMES ? h('span', { class: 'muted' }, ` +${sum.buildings.length - SHOWN_NAMES}`) : null) : null;
    return h('li', { class: 'dep-row dep-' + id },
      h('label', { class: 'dep-check', title: g.hint },
        box, depSwatch(app, id),
        h('span', { class: 'dep-l' }, g.label, ' ', h('b', null, n === null ? '(…)' : `(${n})`)),
        sum ? h('span', { class: 'muted small', id: `dep-h-${id}` }, id === 'internal'
          ? ` ${sum.buildings.length} ${plural(sum.buildings.length, 'plik', 'pliki', 'plików')}` : ` ${sum.imports} ${plural(sum.imports, 'import', 'importy', 'importów')}`) : null),
      names);
  });
  const impl = implRow(app, ctx);
  if (impl) rows.push(impl);
  return h('section', { class: 'p-sec dep-block' }, h('h3', null, 'Zależności na mapie'), h('ul', { class: 'dep-list' }, ...rows),
    ready && !groups!.out.buildings.length && !groups!.in.buildings.length ? h('p', { class: 'muted small' }, ctx.t === 'a' ? 'Żadnych importów przez granicę osiedla.' : 'Nie importuje i nikt go nie importuje.') : null);
}
