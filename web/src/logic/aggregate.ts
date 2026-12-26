// Bubble aggregation: group by city when far, by district when nearer, single anchors when close,
// then merge whatever still overlaps on screen so bubbles never pile up.

export type Sev = 'bad' | 'warn' | 'info';
export const SEV_RANK: Record<Sev, number> = { bad: 3, warn: 2, info: 1 };

export interface BubbleItem {
  id: string;
  anchorKey: string; // items with the same anchor always share a bubble
  cityId: string;
  districtId: string;
  x: number; y: number; z: number;
  severity: Sev;
  /** Decided or otherwise quiet items rank lower than open ones. */
  quiet?: boolean;
}

export interface ScreenPoint { sx: number; sy: number; visible: boolean }

export interface AggregateView {
  project(x: number, y: number, z: number): ScreenPoint;
  /** On-screen size in px of a city or district (for choosing the aggregation level). */
  sizeOf(level: 'city' | 'district', id: string): number;
  cityPx: number;     // below this a whole city collapses into one bubble
  districtPx: number; // below this a district collapses into one bubble
  minGap: number;     // minimum distance between bubble centres in px
}

export interface PlacedBubble<T extends BubbleItem = BubbleItem> {
  key: string;
  level: 'city' | 'district' | 'anchor';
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

export function groupKey(item: BubbleItem, view: AggregateView): { key: string; level: PlacedBubble['level'] } {
  if (view.sizeOf('city', item.cityId) < view.cityPx) return { key: 'c:' + item.cityId, level: 'city' };
  if (view.sizeOf('district', item.districtId) < view.districtPx) return { key: 'd:' + item.districtId, level: 'district' };
  return { key: 'a:' + item.anchorKey, level: 'anchor' };
}

export function aggregate<T extends BubbleItem>(items: T[], view: AggregateView): PlacedBubble<T>[] {
  const groups = new Map<string, { level: PlacedBubble['level']; items: T[] }>();
  for (const it of items) {
    const { key, level } = groupKey(it, view);
    const g = groups.get(key);
    if (g) g.items.push(it); else groups.set(key, { level, items: [it] });
  }
  const candidates: PlacedBubble<T>[] = [];
  for (const [key, g] of groups) {
    let x = 0, y = 0, z = 0;
    for (const it of g.items) { x += it.x; y = Math.max(y, it.y); z += it.z; }
    const p = view.project(x / g.items.length, y, z / g.items.length);
    if (!p.visible) continue;
    candidates.push({
      key, level: g.level, items: g.items, sx: p.sx, sy: p.sy,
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
      if (hit.level === 'anchor') hit.level = c.level === 'anchor' ? 'district' : c.level;
    } else {
      placed.push({ ...c, items: c.items.slice() });
    }
  }
  return placed;
}
