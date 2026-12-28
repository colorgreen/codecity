// The last stretch of a selected building's streets inside the other estate. The server bundles the imports between
// one pair of estates into one street that ends at the far estate's entrance (docs/contract.md, "Streets on demand"),
// so a "Zależy od" street stopped at the gate and a "Używają go" street began there: inside the estate, up to the doors
// of the files it stands for, nothing was drawn. A tail continues the street from the entrance over the estate's lanes
// and the drive to each of those doors ("Zależy od": entrance -> door, "Używają go": door -> entrance), so every arrow
// reaches its building. Pure.
import type { Network, Road } from '../types';
import { doorNodes, netRoutesFrom } from './netPath';
import type { XZ } from './polyline';

export interface TailItem {
  id: string;
  kind: string;
  points: XZ[];
  segments: string[];
  roadIds: string[];
  count: number;
  /** false: no arrowhead at the end (a bundle that goes on in its tails, a tail that goes on in its bundle) */
  head?: boolean;
  /** a tail of the bundle with the same id */
  tail?: boolean;
}

/** The network node at a point (within 5 cm), null when none. */
function nodeAt(net: Network, p: XZ | undefined): Network['nodes'][number] | null {
  if (!p) return null;
  let best: Network['nodes'][number] | null = null, bd = 0.05;
  for (const n of net.nodes) { const d = Math.hypot(n.x - p[0], n.z - p[1]); if (d <= bd) { bd = d; best = n; } }
  return best;
}

/**
 * The streets of the selected building `selId` with the tails of its bundles: a bundle whose far end (the end of a
 * "Zależy od", the start of a "Używają go") is not a door gets one tail per building it stands for, routed on the
 * network from that end to the building's door (drives only at the door). The bundle loses its arrowhead to its "Zależy
 * od" tails (they carry it to the doors); "Używają go" tails have none (the bundle carries it to the selection). Other
 * kinds, bundles that end at a door and buildings with no road to them stay as they are. Tails keep the bundle's id,
 * so picking or lighting one is the bundle.
 */
export function withTails<T extends TailItem>(items: T[], net: Network | null | undefined, road: (id: string) => Pick<Road, 'from' | 'to'> | undefined, selId: string): T[] {
  if (!net) return items;
  const doors = doorNodes(net);
  const out: T[] = [];
  const routes = new Map<string, ReturnType<typeof netRoutesFrom>>();
  for (const it of items) {
    const dir = it.kind === 'out' ? 1 : it.kind === 'in' ? -1 : 0;
    const far = dir > 0 ? it.points[it.points.length - 1] : dir < 0 ? it.points[0] : undefined;
    const node = dir ? nodeAt(net, far) : null;
    if (!node || node.kind === 'door') { out.push(it); continue; }
    // the buildings at the far end, with the number of imports to (or from) each
    const ends = new Map<string, string[]>();
    for (const rid of it.roadIds) {
      const r = road(rid);
      const b = r ? (dir > 0 ? r.to : r.from) : undefined;
      if (!b || b === selId) continue;
      const l = ends.get(b);
      if (l) l.push(rid); else ends.set(b, [rid]);
    }
    let found = routes.get(node.id);
    if (!found) {
      found = netRoutesFrom(net, node.id, [...ends.keys()].map((b) => doors.get(b)).filter((d): d is string => !!d));
      routes.set(node.id, found);
    }
    const tails: T[] = [];
    for (const [b, rids] of [...ends].sort((x, y) => (x[0] < y[0] ? -1 : 1))) {
      const d = doors.get(b), r = d ? found.get(d) : undefined;
      if (!r) continue;
      const points = dir > 0 ? r.points : [...r.points].reverse(), segments = dir > 0 ? r.segments : [...r.segments].reverse();
      tails.push({ ...it, points, segments, roadIds: rids, count: rids.length, head: dir > 0, tail: true });
    }
    out.push(tails.length && dir > 0 ? { ...it, head: false } : it, ...tails);
  }
  return out;
}
