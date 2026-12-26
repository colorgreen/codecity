// Bubble aggregation over the area tree: a whole city collapses into one bubble when far; nearer, items collapse into
// the highest estate on their chain that is still too small on screen to show them apart; close up they sit on their
// own anchors. Whatever still overlaps on screen is merged, so bubbles never pile up.

export type Sev = 'bad' | 'warn' | 'info';
export const SEV_RANK: Record<Sev, number> = { bad: 3, warn: 2, info: 1 };

export interface BubbleItem {
  id: string;
  anchorKey: string; // items with the same anchor always share a bubble
  cityId: string;
  /** area ids from the district down to the deepest area of the anchor (may be empty) */
  areaChain: string[];
  x: number; y: number; z: number;
  severity: Sev;
  /** Decided or otherwise quiet items rank lower than open ones. */
  quiet?: boolean;
}

export interface ScreenPoint { sx: number; sy: number; visible: boolean }

export type BubbleLevel = 'city' | 'area' | 'anchor';

export interface AggregateView {
  project(x: number, y: number, z: number): ScreenPoint;
  /** On-screen size in px of a city or an area (for choosing the aggregation level). */
  sizeOf(level: 'city' | 'area', id: string): number;
  cityPx: number; // below this a whole city collapses into one bubble
  areaPx: number; // below this an estate collapses into one bubble
  minGap: number; // minimum distance between bubble centres in px
}

export interface PlacedBubble<T extends BubbleItem = BubbleItem> {
  key: string;
  level: BubbleLevel;
  /** the city or area the bubble stands for (level city / area) */
  groupId: string | null;
  items: T[];
  sx: number; sy: number;
  severity: Sev;
  open: number; // items that are not quiet
}

function worst<T extends BubbleItem>(items: T[]): Sev {
  let best: Sev = 'info';
  for (const it of items) if (SEV_RANK[it.severity] > SEV_RANK[best]) best = it.severity;
  return best;
}

/** Nearest ancestor that fits: walk the chain from the district down and stop at the first estate too small to split. */
export function groupKey(item: BubbleItem, view: AggregateView): { key: string; level: BubbleLevel; groupId: string | null } {
  if (view.sizeOf('city', item.cityId) < view.cityPx) return { key: 'c:' + item.cityId, level: 'city', groupId: item.cityId };
  for (const id of item.areaChain) {
    if (view.sizeOf('area', id) < view.areaPx) return { key: 'a:' + id, level: 'area', groupId: id };
  }
  return { key: 'p:' + item.anchorKey, level: 'anchor', groupId: null };
}

export function aggregate<T extends BubbleItem>(items: T[], view: AggregateView): PlacedBubble<T>[] {
  const groups = new Map<string, { level: BubbleLevel; groupId: string | null; items: T[] }>();
  for (const it of items) {
    const { key, level, groupId } = groupKey(it, view);
    const g = groups.get(key);
    if (g) g.items.push(it); else groups.set(key, { level, groupId, items: [it] });
  }
  const candidates: PlacedBubble<T>[] = [];
  for (const [key, g] of groups) {
    let x = 0, y = 0, z = 0;
    for (const it of g.items) { x += it.x; y = Math.max(y, it.y); z += it.z; }
    const p = view.project(x / g.items.length, y, z / g.items.length);
    if (!p.visible) continue;
    candidates.push({
      key, level: g.level, groupId: g.groupId, items: g.items, sx: p.sx, sy: p.sy,
      severity: worst(g.items), open: g.items.filter((i) => !i.quiet).length,
    });
  }
  candidates.sort((a, b) =>
    (b.open > 0 ? 1 : 0) - (a.open > 0 ? 1 : 0) ||
    SEV_RANK[b.severity] - SEV_RANK[a.severity] ||
    b.items.length - a.items.length ||
    (a.key < b.key ? -1 : 1));
  const placed: PlacedBubble<T>[] = [];
  // bubbles are wider than tall: compare on a box, not a circle
  const gapX = view.minGap * 1.2, gapY = view.minGap * 0.75;
  for (const c of candidates) {
    const hit = placed.find((p) => Math.abs(p.sx - c.sx) < gapX && Math.abs(p.sy - c.sy) < gapY);
    if (hit) {
      hit.items = hit.items.concat(c.items);
      hit.severity = worst(hit.items);
      hit.open += c.open;
      if (hit.level === 'anchor') { hit.level = c.level === 'anchor' ? 'area' : c.level; hit.groupId = c.groupId; }
    } else {
      placed.push({ ...c, items: c.items.slice() });
    }
  }
  return placed;
}
