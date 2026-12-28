// Abstractions on the cards (docs/contract.md "Abstractions"): the block of a building that declares one (its verdict,
// up to three reasons, its implementations and users as links), the line "Implementuje B" of an implementation, the
// folded "w praktyce trafia do" of a user, and the "Implementuje / Implementacje" row of the dependency block.
import type { App } from '../../app/app';
import type { Abstraction } from '../../types';
import { h, plural } from '../dom';
import { link } from '../panel';
import { toCss } from '../../logic/lens';
import { abstractionReasons, abstractionVerdict, implLinks, implWord, KIND_WORD, reachesThrough, styleColor, styleFor, ABS_STYLE_INFO } from '../../logic/abstractions';

const SHOWN = 3;

function names(app: App, ids: string[], n = SHOWN): (Node | string)[] {
  const idx = app.idx!;
  const out: (Node | string)[] = ids.slice(0, n).flatMap((bid, i) => [i ? ', ' : '', link(idx.building(bid)?.name ?? bid, () => app.select({ t: 'b', id: bid }), idx.building(bid)?.path)]);
  if (ids.length > n) out.push(h('span', { class: 'muted' }, ` +${ids.length - n}`));
  return out;
}

/** An implementation as a link: its building, or its name and file when it has none. */
function implNode(app: App, i: Abstraction['implementations'][number]): Node {
  const b = app.idx!.building(i.buildingId);
  const label = i.name + (i.structural ? ' (strukturalnie)' : '');
  return b ? link(label, () => app.select({ t: 'b', id: b.id }), b.path) : h('span', { class: 'muted', title: i.path }, label);
}

/** The abstraction itself as a link: its building, or its name when it stands in a file that is no building. */
function absNode(app: App, a: Abstraction): Node {
  const b = app.idx!.building(a.buildingId);
  return b ? link(a.name, () => app.select({ t: 'b', id: b.id }), `${KIND_WORD[a.kind]} w ${a.path}`) : h('b', { title: a.path }, a.name);
}

/** A colour swatch of the abstraction's style. */
function swatch(app: App, a: Abstraction): HTMLElement {
  const st = styleFor(a.role, app.absStyle);
  return h('span', { class: 'abs-sw abs-sw-' + st, 'aria-hidden': 'true', style: `--c:${toCss(styleColor(a, st))}`, title: ABS_STYLE_INFO[st].name });
}

/** The building card's block about abstractions: what it declares, what it implements, what it reaches through them. */
export function abstractionSection(app: App, bid: string): HTMLElement | null {
  const idx = app.idx!, ix = idx.abs, b = idx.building(bid);
  if (!b) return null;
  const own = ix.at.get(bid) ?? [];
  const implemented = ix.implementsOf.get(bid) ?? [];
  const reach = reachesThrough(ix, bid);
  if (!own.length && !implemented.length && !reach.length) return null;
  const parts: (Node | null)[] = [];
  for (const a of own) {
    const home = idx.area(b.areaId);
    const inside = home ? idx.tree.subtree(home.id) : new Set<string>();
    const outside = a.users.filter((u) => !inside.has(idx.areaOf(u) ?? '')).length;
    const reg = a.registryBuildingId && a.registryBuildingId !== bid ? idx.building(a.registryBuildingId)?.name ?? null : a.registryBuildingId === bid ? 'tym pliku' : null;
    const why = abstractionReasons(a, outside, reg);
    parts.push(h('div', { class: 'abs-own' },
      h('div', { class: 'verdict v-info abs-verdict' }, swatch(app, a), h('span', null, `${abstractionVerdict(a, home?.name ?? null)}: `, h('b', null, a.name))),
      why.length ? h('ul', { class: 'reasons' }, ...why.map((t) => h('li', null, t))) : null,
      a.implementations.length ? h('p', { class: 'small abs-row' }, h('span', { class: 'muted' }, `Implementacje (${a.implementations.length}): `),
        ...a.implementations.slice(0, SHOWN).flatMap((i, k) => [k ? ', ' : '', implNode(app, i)]),
        a.implementations.length > SHOWN ? h('span', { class: 'muted' }, ` +${a.implementations.length - SHOWN}`) : null) : null,
      a.users.length ? h('p', { class: 'small abs-row' }, h('span', { class: 'muted' }, `Używają (${a.users.length}): `), ...names(app, a.users)) : null));
  }
  if (implemented.length) {
    parts.push(h('p', { class: 'small abs-row abs-impl' }, h('span', { class: 'muted' }, 'Implementuje '),
      ...implemented.slice(0, SHOWN).flatMap((a, k) => [k ? ', ' : '', absNode(app, a), h('span', { class: 'muted' }, ` (${KIND_WORD[a.kind].toLowerCase()})`)])));
  }
  if (reach.length) {
    const all = [...new Set(reach.flatMap((r) => r.implementations))];
    parts.push(h('details', { class: 'abs-reach small', 'data-k': 'abs-reach' },
      h('summary', null, `Zależy od ${reach.map((r) => r.abstraction.name).slice(0, 2).join(', ')}${reach.length > 2 ? '…' : ''}: w praktyce trafia do ${all.length} ${plural(all.length, 'pliku', 'plików', 'plików')}`),
      h('p', null, ...names(app, all, 8))));
  }
  return h('section', { class: 'p-sec abs-block' }, ...parts);
}

/**
 * The "Implementuje / Implementacje" row of the dependency block (null when the building or estate has none): a
 * building's checkbox draws its links along the roads; an estate only lists them (no links on the map).
 */
export function implRow(app: App, ctx: { t: 'b' | 'a'; id: string }): HTMLElement | null {
  const idx = app.idx!, ix = idx.abs;
  let implementations: string[] = [], implementsIds: Abstraction[] = [], total = 0;
  if (ctx.t === 'b') {
    total = (ix.at.get(ctx.id) ?? []).reduce((n, a) => n + a.implementations.length, 0);
    implementations = [...new Set((ix.at.get(ctx.id) ?? []).flatMap((a) => a.implementations.map((i) => i.buildingId)).filter((x): x is string => !!x && x !== ctx.id))];
    implementsIds = ix.implementsOf.get(ctx.id) ?? [];
    if (!total && !implementsIds.length) return null;
  } else {
    const inside = idx.tree.subtree(ctx.id);
    const links = implLinks(ix, { t: 'a', inside: (b) => inside.has(idx.areaOf(b) ?? '') }, app.absStyle);
    if (!links.length) return null;
    implementations = [...new Set(links.map((l) => l.from))];
    total = implementations.length;
  }
  const n = total + implementsIds.length;
  const list = [...implementsIds.map((a) => a.buildingId).filter((x): x is string => !!x), ...implementations];
  const sw = h('span', { class: 'dep-sw dep-sw-impl', 'aria-hidden': 'true' });
  const label = h('span', { class: 'dep-l' }, 'Implementuje / Implementacje', ' ', h('b', null, `(${n})`));
  if (ctx.t === 'a') {
    // an estate: listed only; the map draws the links of one selected building
    return h('li', { class: 'dep-row dep-impl' },
      h('span', { class: 'dep-check', title: 'Strzałki „implementuje” pokazują się po wybraniu budynku' },
        sw, label, h('span', { class: 'muted small', id: 'dep-h-impl' }, ` ${implWord(implementations.length)} przez granicę · strzałki po wybraniu budynku`)),
      list.length ? h('span', { class: 'dep-names small' }, ...names(app, list)) : null);
  }
  const box = h('input', { type: 'checkbox', checked: app.depShow.impl, 'aria-describedby': 'dep-h-impl',
    onchange: (e: Event) => {
      app.setDepShown('impl', (e.target as HTMLInputElement).checked);
      requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.panel .dep-impl input')?.focus({ preventScroll: true }));
    } });
  const detail = [implementsIds.length ? `implementuje ${implementsIds.length}` : '', total ? implWord(total) : ''].filter(Boolean).join(', ');
  return h('li', { class: 'dep-row dep-impl' },
    h('label', { class: 'dep-check', title: 'Od implementacji do abstrakcji, wzdłuż dróg, z pustym grotem; strukturalne (bez dziedziczenia) przerywane' },
      box, sw, label,
      h('span', { class: 'muted small', id: 'dep-h-impl' }, ' ' + detail)),
    list.length ? h('span', { class: 'dep-names small' }, ...names(app, list)) : null);
}
