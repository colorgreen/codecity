// The web of a selection: which estates its dependency roads lead to, in which direction, and which of them depend on
// each other with it (docs/contract.md, "Streets on demand"). One direction between two estates is the calm normal
// case; both directions are the signal. Imports made by an `entry` building (the composition root) are wiring: they
// make no dependency "both ways", as in the flags of a flow and in `Area.boundary`. Pure.
import type { Flow, Road, Street } from '../types';
import type { AreaTree } from './areas';
import type { DepContext, StreetDir } from './deps';
import { plural } from './plural';

type RoadOf = (id: string) => Pick<Road, 'from' | 'to'> | undefined;
type StreetEnds = Pick<Street, 'roadIds' | 'fromBuildingId' | 'toBuildingId' | 'fromAreaId' | 'toAreaId'>;

/** The estate at the far end of a selection's street. */
export const partnerArea = (s: Pick<Street, 'fromAreaId' | 'toAreaId'>, dir: StreetDir): string | null => (dir === 'internal' ? null : dir === 'out' ? s.toAreaId : s.fromAreaId);

/** Who is at the far end: an estate, or for a selected building a single file of its own estate. */
function partnerKey(ctx: DepContext, s: StreetEnds, dir: StreetDir, areaOf: (bid: string) => string | undefined): string | null {
  const area = partnerArea(s, dir), bid = dir === 'out' ? s.toBuildingId : s.fromBuildingId;
  if (ctx.t === 'b' && bid && areaOf(ctx.id) === area) return 'b:' + bid;
  return area ? 'a:' + area : null;
}

/** The streets (by index) of partners the selection depends on and that depend on it. */
export function mutualStreets(ctx: DepContext, streets: StreetEnds[], dirOf: (s: StreetEnds) => StreetDir, road: RoadOf,
  areaOf: (bid: string) => string | undefined, isEntry: (bid: string) => boolean): Set<number> {
  const out = new Set<string>(), back = new Set<string>();
  const keys = streets.map((s) => {
    const d = dirOf(s);
    if (d === 'internal') return null;
    const k = partnerKey(ctx, s, d, areaOf);
    // wiring alone is no dependency back
    if (k && !(s.roadIds.length && s.roadIds.every((id) => isEntry(road(id)?.from ?? '')))) (d === 'out' ? out : back).add(k);
    return k;
  });
  return new Set(keys.flatMap((k, i) => (k && out.has(k) && back.has(k) ? [i] : [])));
}

/** A flow whose estates depend on each other: its opposite direction exists and neither of the two is wiring alone. */
export function mutualFlow(f: Flow, byId: (id: string) => Flow | undefined): boolean {
  const back = f.reverse ? byId(f.reverse.flowId) : undefined;
  const real = (x: Flow) => x.imports - x.wiring + x.calls > 0;
  return !!back && real(f) && real(back);
}

export interface EstateWeb {
  /** estates it depends on */
  out: Set<string>;
  /** estates that depend on it */
  in: Set<string>;
  /** estates in both */
  both: Set<string>;
}

/**
 * How embedded an estate is: the estates at the ends of its web, counted as the server bundles its streets (the
 * sibling just below the lowest common estate; for a file standing directly in a common estate, that estate).
 */
export function estateWeb(areaId: string, roads: Pick<Road, 'from' | 'to'>[], tree: AreaTree, areaOf: (bid: string) => string | undefined, isEntry: (bid: string) => boolean): EstateWeb {
  const inside = tree.subtree(areaId), web: EstateWeb = { out: new Set(), in: new Set(), both: new Set() };
  const partner = (near: string, far: string): string | undefined => {
    const n = tree.chain(near), f = tree.chain(far);
    return (f.find((a, i) => a.id !== n[i]?.id) ?? f[f.length - 1])?.id;
  };
  for (const r of roads) {
    const from = areaOf(r.from) ?? '', to = areaOf(r.to) ?? '', f = inside.has(from), t = inside.has(to);
    if (f === t || isEntry(r.from)) continue;
    const p = f ? partner(from, to) : partner(to, from);
    if (p) (f ? web.out : web.in).add(p);
  }
  for (const p of web.out) if (web.in.has(p)) web.both.add(p);
  return web;
}

/** The estate card's line: "Zależy od 4 osiedli · używa go 11 · w obie strony 2"; null for an estate that touches no other. */
export function webSentence(w: { out: number; in: number; both: number }): string | null {
  if (!w.out && !w.in) return null;
  if (!w.out) return `Używa go ${w.in} ${plural(w.in, 'osiedle', 'osiedla', 'osiedli')}`;
  return [`Zależy od ${w.out} ${plural(w.out, 'osiedla', 'osiedli', 'osiedli')}`, w.in ? `używa go ${w.in}` : '', w.both ? `w obie strony ${w.both}` : ''].filter(Boolean).join(' · ');
}
