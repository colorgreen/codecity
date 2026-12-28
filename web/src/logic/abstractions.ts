// Abstractions on the map (docs/contract.md "Abstractions"): which of the three styles draws each one, the owner's
// choice in "Sterowanie" (persisted), lookups per building, the "implementuje" links of a selection and their road
// paths, the split of streets between "Używają go" and "Implementuje", and the Polish texts of the card. Pure, no
// three.js.
import type { Abstraction, AbstractionKind, AbstractionRole, Network, Road, Street } from '../types';
import type { PrefStore } from '../camera/prefs';
import { doorNodes, netPathsFrom } from './netPath';

/** Brama: a gatehouse in the estate's wall (port); Krzyż targowy: a market square (strategy); Szkic: a blueprint (base). */
export type AbsStyle = 'brama' | 'krzyz' | 'szkic';
export type AbsStyleSetting = 'auto' | AbsStyle;

export const ABS_STYLE_SETTINGS: { id: AbsStyleSetting; label: string }[] = [
  { id: 'auto', label: 'Automatycznie' }, { id: 'brama', label: 'Brama' }, { id: 'krzyz', label: 'Krzyż targowy' }, { id: 'szkic', label: 'Szkic' },
];
export const ABS_STYLE_INFO: Record<AbsStyle, { name: string; what: string }> = {
  brama: { name: 'Brama', what: 'port: brama w krótkim murze na granicy osiedla, od strony użytkowników' },
  krzyz: { name: 'Krzyż targowy', what: 'strategia: plac z krzyżem targowym, implementacje jak kramy w jednym kolorze' },
  szkic: { name: 'Szkic', what: 'klasa bazowa: budynek jako przezroczysty szkic, implementacje ze strzałką „implementuje”' },
};
export const ROLE_STYLE: Record<AbstractionRole, AbsStyle> = { port: 'brama', strategy: 'krzyz', base: 'szkic' };

/** The style an abstraction is drawn in: the owner's choice, or by its role. */
export function styleFor(role: AbstractionRole, setting: AbsStyleSetting): AbsStyle {
  return setting === 'auto' ? ROLE_STYLE[role] : setting;
}

export const ABS_STYLE_KEY = 'codecity:abstractions:v1:style';

export function readAbsStyle(store: PrefStore | null | undefined): AbsStyleSetting {
  try {
    const v = store?.getItem(ABS_STYLE_KEY);
    return ABS_STYLE_SETTINGS.some((s) => s.id === v) ? (v as AbsStyleSetting) : 'auto';
  } catch { return 'auto'; }
}

export function writeAbsStyle(store: PrefStore | null | undefined, v: AbsStyleSetting): void {
  try {
    if (!store) return;
    if (v === 'auto') { if (store.removeItem) store.removeItem(ABS_STYLE_KEY); else store.setItem(ABS_STYLE_KEY, 'auto'); }
    else store.setItem(ABS_STYLE_KEY, v);
  } catch { /* private mode: this session only */ }
}

/** Colours: the gate red of the walled estates, a market amber, the blueprint blue; the "implementuje" line. */
export const ABS_COL: Record<AbsStyle, number> = { brama: 0x8c3b2e, krzyz: 0xc98a1b, szkic: 0x3d7fd9 };
export const IMPL_COL = 0x3d7fd9;

/** Which abstraction a building shows when several stand there: explicit ones before families and facades. */
const KIND_RANK: Record<AbstractionKind, number> = { interface: 0, abstract: 0, protocol: 0, family: 1, facade: 2 };

export class AbsIndex {
  byId = new Map<string, Abstraction>();
  /** abstractions declared in a building, the shown one first */
  at = new Map<string, Abstraction[]>();
  /** abstractions a building implements */
  implementsOf = new Map<string, Abstraction[]>();
  /** abstractions a building uses */
  usesOf = new Map<string, Abstraction[]>();
  /** "impl>abstraction" building pairs: the import that is an implementation, not a use */
  pairs = new Set<string>();

  constructor(list: readonly Abstraction[]) {
    const push = (m: Map<string, Abstraction[]>, k: string, a: Abstraction) => { const l = m.get(k); if (!l) m.set(k, [a]); else if (!l.includes(a)) l.push(a); };
    for (const a of list) {
      this.byId.set(a.id, a);
      if (a.buildingId) push(this.at, a.buildingId, a);
      for (const i of a.implementations) {
        if (!i.buildingId) continue;
        push(this.implementsOf, i.buildingId, a);
        if (a.buildingId && i.buildingId !== a.buildingId) this.pairs.add(i.buildingId + '>' + a.buildingId);
      }
      for (const u of a.users) push(this.usesOf, u, a);
    }
    for (const l of this.at.values()) l.sort((x, y) => KIND_RANK[x.kind] - KIND_RANK[y.kind] || (x.id < y.id ? -1 : 1));
  }

  /** The abstraction a building is drawn as (null: a plain building). */
  shown(bid: string): Abstraction | null { return this.at.get(bid)?.[0] ?? null; }
  isImplRoad(r: Pick<Road, 'from' | 'to'>): boolean { return this.pairs.has(r.from + '>' + r.to); }
  /** Something to show in the "Implementuje / Implementacje" group of a building. */
  hasImpl(bid: string): boolean {
    return (this.at.get(bid) ?? []).some((a) => a.implementations.length > 0) || (this.implementsOf.get(bid)?.length ?? 0) > 0;
  }
}

/** One "implementuje" link: from the implementation to the abstraction (never to its users). */
export interface ImplLink { from: string; to: string; abstractionId: string; style: AbsStyle; structural: boolean }

/**
 * The implementation links of a selected building: to it from its implementations (it is an abstraction) and from it
 * to the abstractions it implements. An estate: the links with one end inside it. Links inside one building are none.
 */
export function implLinks(ix: AbsIndex, ctx: { t: 'b'; id: string } | { t: 'a'; inside: (bid: string) => boolean }, setting: AbsStyleSetting): ImplLink[] {
  const out: ImplLink[] = [];
  const seen = new Set<string>();
  const add = (a: Abstraction, from: string | null, structural: boolean) => {
    if (!from || !a.buildingId || from === a.buildingId) return;
    const k = from + '>' + a.buildingId + '>' + a.id;
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ from, to: a.buildingId, abstractionId: a.id, style: styleFor(a.role, setting), structural });
  };
  const of = (bid: string) => {
    for (const a of ix.at.get(bid) ?? []) for (const i of a.implementations) add(a, i.buildingId, i.structural);
    for (const a of ix.implementsOf.get(bid) ?? []) add(a, bid, a.implementations.find((i) => i.buildingId === bid)?.structural ?? false);
  };
  if (ctx.t === 'b') of(ctx.id);
  else for (const a of ix.byId.values()) for (const i of a.implementations) {
    if (!i.buildingId || !a.buildingId) continue;
    if (ctx.inside(i.buildingId) !== ctx.inside(a.buildingId)) add(a, i.buildingId, i.structural);
  }
  return out;
}

/**
 * Whose "implementuje" links the map draws: only a single selected building's, with the group switched on; an estate,
 * any other selection or none draws no links (its card still lists them).
 */
export function implSelection(sel: { t: string; id: string } | null | undefined, on: boolean): string | null {
  return on && sel?.t === 'b' ? sel.id : null;
}

/**
 * The road paths of a selected building's links, aligned with `links`: one search from its door over the network to
 * the doors at the other ends; each path runs from the link's implementation to its abstraction (door to door). null
 * where a building has no door or the two are not connected (the caller falls back to an arc).
 */
export function implPaths(net: Network | null | undefined, links: readonly ImplLink[], selId: string): ([number, number][] | null)[] {
  if (!net || !links.length) return links.map(() => null);
  const doors = doorNodes(net), start = doors.get(selId);
  if (!start) return links.map(() => null);
  const other = (l: ImplLink) => (l.from === selId ? l.to : l.from);
  const want = links.map((l) => doors.get(other(l))).filter((x): x is string => !!x);
  const paths = netPathsFrom(net, start, want);
  return links.map((l) => {
    if (l.from !== selId && l.to !== selId) return null;
    const d = doors.get(other(l)), p = d ? paths.get(d) : undefined;
    if (!p) return null;
    return l.from === selId ? p : [...p].reverse();
  });
}

/** A line cut `len` metres short of its end (at most `max` of its length); [] for a line with no length. */
export function trimEnd(line: readonly [number, number][], len: number, max = 0.6): [number, number][] {
  let total = 0;
  for (let i = 1; i < line.length; i++) total += Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
  if (line.length < 2 || total <= 0) return [];
  const pts = line.map((p) => [p[0], p[1]] as [number, number]);
  let left = Math.min(len, total * max);
  while (pts.length > 2 && left > 0) {
    const p = pts[pts.length - 1], q = pts[pts.length - 2], s = Math.hypot(p[0] - q[0], p[1] - q[1]);
    if (s <= left) { pts.pop(); left -= s; continue; }
    break;
  }
  if (left > 0) {
    const p = pts[pts.length - 1], q = pts[pts.length - 2], s = Math.hypot(p[0] - q[0], p[1] - q[1]);
    const f = s > 0 ? Math.max(0, (s - left) / s) : 0;
    pts[pts.length - 1] = [q[0] + (p[0] - q[0]) * f, q[1] + (p[1] - q[1]) * f];
  }
  return pts;
}

/**
 * Streets without the imports that are implementations: such a road is drawn as an "implementuje" link instead of a
 * "Używają go" / "Zależy od" street. A street left with no road is dropped; its count follows its roads.
 */
export function withoutImplRoads<S extends Pick<Street, 'roadIds' | 'count'>>(streets: S[], road: (id: string) => Pick<Road, 'from' | 'to'> | undefined, ix: AbsIndex): S[] {
  if (!ix.pairs.size) return streets;
  const out: S[] = [];
  for (const s of streets) {
    const keep = s.roadIds.filter((id) => { const r = road(id); return !r || !ix.isImplRoad(r); });
    if (keep.length === s.roadIds.length) out.push(s);
    else if (keep.length) out.push({ ...s, roadIds: keep, count: Math.max(1, Math.round(s.count * keep.length / s.roadIds.length)) });
  }
  return out;
}

export const KIND_WORD: Record<AbstractionKind, string> = {
  interface: 'Interfejs', abstract: 'Klasa abstrakcyjna', protocol: 'Protokół', family: 'Rodzina strategii', facade: 'Fasada',
};

const plural = (n: number, one: string, few: string, many: string) => {
  const m10 = n % 10, m100 = n % 100;
  return n === 1 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many;
};
export const implWord = (n: number) => `${n} ${plural(n, 'implementacja', 'implementacje', 'implementacji')}`;

/** The verdict line of an abstraction's card: "Interfejs · port osiedla X", "Strategia: 3 implementacje", "Klasa bazowa". */
export function abstractionVerdict(a: Abstraction, estate: string | null): string {
  const n = a.implementations.length;
  if (a.role === 'port') return `${KIND_WORD[a.kind]} · port ${estate ? 'osiedla ' + estate : 'osiedla'}`;
  if (a.role === 'strategy') return `Strategia: ${implWord(n)}`;
  if (a.kind === 'abstract') return 'Klasa bazowa';
  return `${KIND_WORD[a.kind]}: ${implWord(n)}`;
}

/**
 * Up to three reasons for the verdict, plain Polish with the numbers: who uses it and from where, how the
 * implementation is chosen, what kind it is.
 */
export function abstractionReasons(a: Abstraction, outsideUsers: number, registryName: string | null): string[] {
  const out: string[] = [];
  const u = a.users.length, n = a.implementations.length, s = a.implementations.filter((i) => i.structural).length;
  if (a.kind === 'facade') out.push(`Jedyne wejście do osiedla: ${u} ${plural(u, 'plik', 'pliki', 'plików')} z zewnątrz importuje tylko ją`);
  else if (u) out.push(`Używa ${u} ${plural(u, 'plik', 'pliki', 'plików')}` + (outsideUsers ? `, ${outsideUsers} spoza osiedla` : ', wszystkie z tego osiedla'));
  else out.push('Nikt jej nie importuje poza implementacjami');
  if (registryName) out.push(`Implementację wybiera rejestr w ${registryName}`);
  else if (a.kind === 'family') out.push('Moduły o tym samym zestawie funkcji, wybierane w czasie działania');
  if (s) out.push(`${s} z ${n} ${plural(n, 'implementacji', 'implementacji', 'implementacji')} bez dziedziczenia (pasują metodami)`);
  else if (a.methods.length && out.length < 3) out.push(`Kontrakt: ${a.methods.slice(0, 4).join(', ')}${a.methods.length > 4 ? ` i ${a.methods.length - 4} więcej` : ''}`);
  return out.slice(0, 3);
}

/** For a user A of abstractions: the buildings it reaches at runtime through them ("w praktyce trafia do"). */
export function reachesThrough(ix: AbsIndex, bid: string): { abstraction: Abstraction; implementations: string[] }[] {
  return (ix.usesOf.get(bid) ?? []).map((a) => ({ abstraction: a, implementations: [...new Set(a.implementations.map((i) => i.buildingId).filter((x): x is string => !!x && x !== bid))] }))
    .filter((x) => x.implementations.length > 0);
}

/**
 * Where a port's gate stands on its estate's border: the point of the rectangle's edge nearest to `toward` (the middle
 * of its users), the direction along that edge and the outward normal.
 */
export function gateSpot(rect: { x: number; z: number; w: number; d: number }, toward: [number, number]): { x: number; z: number; dx: number; dz: number; nx: number; nz: number } {
  const cx = Math.min(rect.x + rect.w, Math.max(rect.x, toward[0])), cz = Math.min(rect.z + rect.d, Math.max(rect.z, toward[1]));
  const edges = [
    { d: Math.abs(cz - rect.z), x: cx, z: rect.z, dx: 1, dz: 0, nx: 0, nz: -1 },
    { d: Math.abs(rect.z + rect.d - cz), x: cx, z: rect.z + rect.d, dx: 1, dz: 0, nx: 0, nz: 1 },
    { d: Math.abs(cx - rect.x), x: rect.x, z: cz, dx: 0, dz: 1, nx: -1, nz: 0 },
    { d: Math.abs(rect.x + rect.w - cx), x: rect.x + rect.w, z: cz, dx: 0, dz: 1, nx: 1, nz: 0 },
  ];
  // a user outside the rectangle: the side it lies on wins (its clamped point is on that edge)
  const inside = toward[0] > rect.x && toward[0] < rect.x + rect.w && toward[1] > rect.z && toward[1] < rect.z + rect.d;
  const best = inside ? edges.reduce((a, b) => (b.d < a.d ? b : a))
    : edges.filter((e) => e.d < 1e-9).reduce((a, b) => (Math.hypot(b.x - toward[0], b.z - toward[1]) < Math.hypot(a.x - toward[0], a.z - toward[1]) ? b : a), edges.find((e) => e.d < 1e-9)!);
  // keep the gate off the corners so its short wall fits along the edge
  const m = 4;
  const x = best.dx ? Math.min(rect.x + rect.w - m, Math.max(rect.x + m, best.x)) : best.x;
  const z = best.dz ? Math.min(rect.z + rect.d - m, Math.max(rect.z + m, best.z)) : best.z;
  return { x, z, dx: best.dx, dz: best.dz, nx: best.nx, nz: best.nz };
}

/** One colour per strategy family (stable by id), so its stalls read together. */
export const FAMILY_COLS = [0xc98a1b, 0x2e8b57, 0x8e44ad, 0xc0392b, 0x16a085, 0xd35400, 0x2c7fb8];
export function familyColor(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return FAMILY_COLS[h % FAMILY_COLS.length];
}

/** The colour of an abstraction's links and marks in its style. */
export function styleColor(a: Pick<Abstraction, 'id'>, style: AbsStyle): number {
  return style === 'krzyz' ? familyColor(a.id) : style === 'brama' ? ABS_COL.brama : IMPL_COL;
}

/**
 * A gentle arc from one point to another (ground plane), bowed to the right of travel by `bow` of its length, stopping
 * `stop` metres short of the end (the edge of the target's house). The "implementuje" link of two buildings the road
 * network does not connect (an older server, no doors).
 */
export function implArc(a: [number, number], b: [number, number], stop: number, bow = 0.12, n = 16): [number, number][] {
  const dx = b[0] - a[0], dz = b[1] - a[1], L = Math.hypot(dx, dz);
  if (L < 1e-6) return [];
  const mx = (a[0] + b[0]) / 2 - (dz / L) * L * bow, mz = (a[1] + b[1]) / 2 + (dx / L) * L * bow;
  const pts: [number, number][] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, u = 1 - t;
    pts.push([u * u * a[0] + 2 * u * t * mx + t * t * b[0], u * u * a[1] + 2 * u * t * mz + t * t * b[1]]);
  }
  // cut the end short of the target
  let left = Math.min(stop, L * 0.4);
  while (pts.length > 2 && left > 0) {
    const p = pts[pts.length - 1], q = pts[pts.length - 2], s = Math.hypot(p[0] - q[0], p[1] - q[1]);
    if (s <= left) { pts.pop(); left -= s; continue; }
    const f = (s - left) / s;
    pts[pts.length - 1] = [q[0] + (p[0] - q[0]) * f, q[1] + (p[1] - q[1]) * f];
    left = 0;
  }
  return pts;
}

/** A hollow arrowhead (UML "implements"): the outline of a triangle at the end of a line, as three short strokes. */
export function hollowHead(line: [number, number][], len: number, half: number): [number, number][][] {
  if (line.length < 2) return [];
  const tip = line[line.length - 1];
  let back = line[line.length - 2];
  for (let i = line.length - 2; i >= 0; i--) { back = line[i]; if (Math.hypot(tip[0] - back[0], tip[1] - back[1]) >= len) break; }
  const dx = tip[0] - back[0], dz = tip[1] - back[1], l = Math.hypot(dx, dz);
  if (l < 1e-9) return [];
  const ux = dx / l, uz = dz / l, nx = -uz, nz = ux, bx = tip[0] - ux * len, bz = tip[1] - uz * len;
  const p1: [number, number] = [bx + nx * half, bz + nz * half], p2: [number, number] = [bx - nx * half, bz - nz * half];
  return [[p1, tip], [tip, p2], [p2, p1]];
}
