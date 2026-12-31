// Owner's view, pure logic: score parts, levels under the attention budget, ranking numbers, marker priorities and
// the screen-space declutter of attention markers. No DOM, no three.js (docs/contract.md, "Owner's view").
import type { Area, AreaInsight, AreaRaw, AttentionLevel, Building, Insights, ScoreParts, SiteStatus } from '../types';

export const PART_KEYS: (keyof ScoreParts)[] = ['churn', 'complexity', 'tangle', 'findings', 'rework', 'attention'];
export const PART_WEIGHT: Record<keyof ScoreParts, number> = { churn: 0.25, complexity: 0.2, tangle: 0.15, findings: 0.15, rework: 0.15, attention: 0.1 };
export const PART_LABEL: Record<keyof ScoreParts, string> = {
  churn: 'Zmiany', complexity: 'Złożoność', tangle: 'Splątanie', findings: 'Uwagi recenzji', rework: 'Poprawki agentów', attention: 'Twoje decyzje',
};
/** What each part measures, for the bar's tooltip. */
export const PART_HINT: Record<keyof ScoreParts, string> = {
  churn: 'zmienione linie względem rozmiaru osiedla w oknie',
  complexity: 'funkcje ponad limit CC na 1000 linii i duże pliki',
  tangle: 'splątania osiedli i oflagowane zależności',
  findings: 'potwierdzone uwagi recenzji (poważne ×3)',
  rework: 'poprawki, nieudana praca i oddane pliki agentów',
  attention: 'pytania, na które musiałeś odpowiedzieć sam',
};

export function scoreOf(p: ScoreParts): number {
  return Math.round(100 * PART_KEYS.reduce((s, k) => s + PART_WEIGHT[k] * clamp01(p[k]), 0));
}

export interface PartBar { key: keyof ScoreParts; label: string; hint: string; value: number; weight: number; points: number }
/** The six parts as bars in a fixed order; `points` is how much the part adds to the score. */
export function partBars(parts: ScoreParts): PartBar[] {
  return PART_KEYS.map((key) => {
    const value = clamp01(parts[key]);
    return { key, label: PART_LABEL[key], hint: PART_HINT[key], value, weight: PART_WEIGHT[key], points: Math.round(100 * PART_WEIGHT[key] * value) };
  });
}

/**
 * Levels by rank, capped by the attention budget: critical = top 5% and score >= 60; bad = next, up to 20% in total,
 * score >= 45; watch = score >= 30; else ok. With fewer than 20 ranked estates at most one is critical.
 */
export function assignLevels(scores: { id: string; score: number }[]): Map<string, AttentionLevel> {
  const n = scores.length;
  const sorted = [...scores].sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1));
  const maxCritical = n < 20 ? Math.min(1, Math.floor(n * 0.05) || (n ? 1 : 0)) : Math.floor(n * 0.05);
  const maxSignal = Math.floor(n * 0.2);
  const out = new Map<string, AttentionLevel>();
  let critical = 0, signal = 0;
  for (const s of sorted) {
    let lvl: AttentionLevel = 'ok';
    if (s.score >= 60 && critical < maxCritical && signal < maxSignal) { lvl = 'critical'; critical++; signal++; }
    else if (s.score >= 45 && signal < maxSignal) { lvl = 'bad'; signal++; }
    else if (s.score >= 30) lvl = 'watch';
    out.set(s.id, lvl);
  }
  return out;
}

/** Percentile parts among the ranked estates: 0 for a raw zero, else the share of estates with a lower or equal value. */
export function percentiles(values: number[]): number[] {
  const pos = values.filter((v) => v > 0).sort((a, b) => a - b);
  return values.map((v) => (v <= 0 || !pos.length ? 0 : pos.filter((x) => x <= v).length / pos.length));
}

/**
 * Ranked estates (contract, "Estates"): areas with at least 3 buildings in their subtree at depth 0 or 1; a
 * district whose ranked children cover at least 80% of its buildings is not ranked itself.
 */
export function rankedEstates(areas: Area[]): Area[] {
  const cand = areas.filter((a) => a.depth <= 1 && a.buildings >= 3);
  const ids = new Set(cand.map((a) => a.id));
  return cand.filter((a) => {
    if (a.depth !== 0) return a.parentId === null || areas.some((p) => p.id === a.parentId && p.depth === 0);
    const kids = cand.filter((k) => k.parentId === a.id && ids.has(k.id));
    if (!kids.length) return true;
    return kids.reduce((s, k) => s + k.buildings, 0) < a.buildings * 0.8;
  });
}

export function rankingOf(areas: Pick<AreaInsight, 'areaId' | 'score' | 'level'>[]): string[] {
  return areas.filter((a) => a.level === 'critical' || a.level === 'bad')
    .sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level] || b.score - a.score || (a.areaId < b.areaId ? -1 : 1))
    .slice(0, 12).map((a) => a.areaId);
}

export const LEVEL_ORDER: Record<AttentionLevel, number> = { critical: 0, bad: 1, watch: 2, ok: 3 };
export const LEVEL_LABEL: Record<AttentionLevel, string> = { critical: 'krytyczne', bad: 'złe', watch: 'do obserwacji', ok: 'w porządku' };

/** Rank number (1-based) of an estate in the ranking, or null. */
export function rankOf(ins: Pick<Insights, 'ranking'> | null, areaId: string): number | null {
  const i = ins ? ins.ranking.indexOf(areaId) : -1;
  return i < 0 ? null : i + 1;
}

/** Estate the digit key jumps to ('1'..'9'), or null. */
export function rankKey(ins: Pick<Insights, 'ranking'> | null, key: string): string | null {
  if (!ins || !/^[1-9]$/.test(key)) return null;
  return ins.ranking[Number(key) - 1] ?? null;
}

/** Rework of an estate's PRs, as the contract weighs it. */
export function reworkOf(r: Pick<AreaRaw, 'fixups' | 'failedWork' | 'revertedFiles' | 'riskEvents'>): number {
  return r.fixups + 2 * r.failedWork + 2 * r.revertedFiles + r.riskEvents;
}

/**
 * "Koszt agentów" lens value 0..1: cost and rework of the PRs in the estate, each relative to the busiest estate,
 * cost weighing a little more (it is what the owner pays).
 */
export function agentWorkValues(list: AreaInsight[]): Map<string, number> {
  const maxCost = Math.max(0, ...list.map((a) => a.raw.costUsd));
  const maxRework = Math.max(0, ...list.map((a) => reworkOf(a.raw)));
  const out = new Map<string, number>();
  for (const a of list) {
    const c = maxCost > 0 ? a.raw.costUsd / maxCost : 0, r = maxRework > 0 ? reworkOf(a.raw) / maxRework : 0;
    out.set(a.areaId, clamp01(0.6 * c + 0.4 * r));
  }
  return out;
}

// ---- attention markers

/** `assess`: an assessed building with proposals that wait. `site`: a PR with a problem (waiting for the owner, red CI, conflict); `work`: an open PR being worked on (calmer). */
export type MarkerKind = 'decision' | 'critical' | 'site' | 'assess' | 'bad' | 'work' | 'watch';
/** Higher wins the declutter: decision > critical > site > assess > bad > work > watch. */
export const MARKER_PRIO: Record<MarkerKind, number> = { decision: 7, critical: 6, site: 5, assess: 4, bad: 3, work: 2, watch: 1 };

/** Marker kind of an estate level, or null when the level shows nothing (`ok`). */
export function levelMarker(level: AttentionLevel): MarkerKind | null {
  return level === 'critical' ? 'critical' : level === 'bad' ? 'bad' : level === 'watch' ? 'watch' : null;
}

export interface MarkerBox { id: string; kind: MarkerKind; sx: number; sy: number; w: number; h: number; order?: number }
export interface PlacedMarker<T extends MarkerBox> {
  item: T; hidden: T[];
  /** where it is drawn (moved off its anchor when it had to step aside) */
  sx: number; sy: number;
}

/**
 * Screen-space declutter. Markers are anchored at their bottom centre (sx, sy) and are w x h px. Higher priority
 * places first. A marker that overlaps an already placed one first tries to step aside (right, left, up, by about
 * its own size); if no spot is free it collapses into the marker it hits (the winner then shows "+N"). Watch dots
 * never step aside: they are the quietest signal.
 */
export function declutter<T extends MarkerBox>(items: T[], pad = 4): PlacedMarker<T>[] {
  const sorted = [...items].sort((a, b) => MARKER_PRIO[b.kind] - MARKER_PRIO[a.kind] || (a.order ?? 0) - (b.order ?? 0) || (a.id < b.id ? -1 : 1));
  const placed: (PlacedMarker<T> & { box: [number, number, number, number] })[] = [];
  const boxAt = (it: T, sx: number, sy: number): [number, number, number, number] => [sx - it.w / 2 - pad, sy - it.h - pad, sx + it.w / 2 + pad, sy + pad];
  const hitOf = (box: [number, number, number, number]) => placed.find((p) => p.box[0] < box[2] && p.box[2] > box[0] && p.box[1] < box[3] && p.box[3] > box[1]);
  for (const it of sorted) {
    const first = hitOf(boxAt(it, it.sx, it.sy));
    if (!first) { placed.push({ item: it, hidden: [], sx: it.sx, sy: it.sy, box: boxAt(it, it.sx, it.sy) }); continue; }
    let spot: [number, number] | null = null;
    if (it.kind !== 'watch') {
      // step just past the marker in the way: to its right, its left, above or below it; never far from home
      const b = first.box;
      const tries: [number, number][] = [
        [b[2] + it.w / 2 + pad, it.sy], [b[0] - it.w / 2 - pad, it.sy], [it.sx, b[1] - pad], [it.sx, b[3] + it.h + pad],
        [b[2] + it.w / 2 + pad, b[1] - pad], [b[0] - it.w / 2 - pad, b[1] - pad],
      ];
      const maxStep = Math.max(56, it.w * 1.6);
      for (const [x, y] of tries) {
        if (Math.hypot(x - it.sx, y - it.sy) > maxStep) continue;
        if (!hitOf(boxAt(it, x, y))) { spot = [x, y]; break; }
      }
    }
    if (spot) placed.push({ item: it, hidden: [], sx: spot[0], sy: spot[1], box: boxAt(it, spot[0], spot[1]) });
    else first.hidden.push(it);
  }
  return placed.map(({ item, hidden, sx, sy }) => ({ item, hidden, sx, sy }));
}

/**
 * The place a marker about many buildings stands: the centroid of the biggest group of them (by area), so a PR
 * that touches two cities does not put its marker on the road between them.
 */
export function clusterPoint<B extends Pick<Building, 'x' | 'z' | 'w' | 'd' | 'areaId'>>(list: B[], groupOf: (b: B) => string = (b) => b.areaId): { x: number; z: number } | null {
  if (!list.length) return null;
  const groups = new Map<string, B[]>();
  for (const b of list) { const k = groupOf(b); const g = groups.get(k); if (g) g.push(b); else groups.set(k, [b]); }
  const best = [...groups.values()].sort((a, b) => b.length - a.length)[0];
  return centroid(best);
}

// ---- sites and decisions

export const SITE_STATUS: Record<SiteStatus, { label: string; why: string; color: string; icon: string; tone: 'gold' | 'red' | 'blue' | 'grey' | 'green' | 'neutral' }> = {
  'waiting-owner': { label: 'czeka na Ciebie', why: 'Agent zadał pytanie i stoi, dopóki nie odpowiesz we frameworku.', color: '#d9a400', icon: 'ask', tone: 'gold' },
  'ci-failing': { label: 'CI nie przechodzi', why: 'Testy lub budowanie na ostatnim commicie się wywracają.', color: '#c8372d', icon: 'cross', tone: 'red' },
  conflict: { label: 'konflikt', why: 'Gałąź nie scala się czysto z bazową; ktoś musi rozwiązać konflikt.', color: '#c8372d', icon: 'conflict', tone: 'red' },
  fixing: { label: 'w poprawkach', why: 'Agent właśnie poprawia uwagi albo konflikt; nic nie musisz robić.', color: '#3b78c4', icon: 'fix', tone: 'blue' },
  'in-review': { label: 'w recenzji', why: 'Ostatnia recenzja jest starsza niż commit albo jej brak; recenzent pracuje.', color: '#7d8791', icon: 'eye', tone: 'grey' },
  ready: { label: 'gotowy', why: 'Recenzja „bierz” i zielone CI: można scalać.', color: '#2f8a45', icon: 'accept', tone: 'green' },
  open: { label: 'otwarty', why: 'Otwarty bez szczególnego stanu.', color: '#9a8f7e', icon: 'site', tone: 'neutral' },
};

/** "3 h", "2 dni", "5 min" */
export function ageLabel(hours: number | null): string {
  if (hours === null || !Number.isFinite(hours) || hours < 0) return '–';
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))} min`;
  if (hours < 48) return `${Math.round(hours)} h`;
  const d = Math.round(hours / 24);
  return `${d} ${d === 1 ? 'dzień' : 'dni'}`;
}

/** Ranked estate of a building: the insight area on its area chain (every building belongs to at most one). */
export function estateOfArea(chainIds: string[], byArea: Map<string, AreaInsight>): AreaInsight | null {
  for (let i = chainIds.length - 1; i >= 0; i--) { const a = byArea.get(chainIds[i]); if (a) return a; }
  return null;
}

/** Centroid of buildings (by their footprints), or null. */
export function centroid(list: Pick<Building, 'x' | 'z' | 'w' | 'd'>[]): { x: number; z: number } | null {
  if (!list.length) return null;
  let x = 0, z = 0;
  for (const b of list) { x += b.x + b.w / 2; z += b.z + b.d / 2; }
  return { x: x / list.length, z: z / list.length };
}

/** Fractional counts (a PR split over estates): at most one decimal, Polish decimal comma. */
export function dec1(v: number): string {
  if (!Number.isFinite(v)) return '–';
  const r = Math.round(v * 10) / 10;
  return Number.isInteger(r) ? String(r) : r.toFixed(1).replace('.', ',');
}

function clamp01(v: number): number { return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0; }

/**
 * Rows per section of the "Gdzie patrzeć" panel before "Pokaż wszystkie". A short window (1280×720 and the like) gets
 * compact one-line rows and fewer of them, so every section head stays in view.
 */
export function panelCaps(height: number): { dec: number; rank: number; site: number; plan: number; compact: boolean } {
  return height < 820 ? { dec: 2, rank: 3, site: 2, plan: 2, compact: true } : { dec: 3, rank: 3, site: 3, plan: 3, compact: false };
}

/** Items standing at the same place (within `eps` metres of the group's first) merged into one group, in first-seen order. */
export function groupByPlace<T extends { x: number; z: number }>(items: T[], eps = 1.5): T[][] {
  const groups: T[][] = [];
  for (const it of items) {
    const g = groups.find((x) => Math.abs(x[0].x - it.x) <= eps && Math.abs(x[0].z - it.z) <= eps);
    if (g) g.push(it); else groups.push([it]);
  }
  return groups;
}

/** Label of a merged decision marker: "3 decyzje czekają na Ciebie". */
export function decisionGroupLabel(n: number): string {
  const m10 = n % 10, m100 = n % 100;
  const few = n !== 1 && m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14);
  return n === 1 ? '1 decyzja czeka na Ciebie' : `${n} ${few ? 'decyzje czekają' : 'decyzji czeka'} na Ciebie`;
}

/** The biggest group of items by `groupOf` (ties: the first seen), with the number of groups; null for none. */
export function mainCluster<T>(list: T[], groupOf: (x: T) => string): { key: string; items: T[]; groups: number } | null {
  if (!list.length) return null;
  const groups = new Map<string, T[]>();
  for (const x of list) { const k = groupOf(x); const g = groups.get(k); if (g) g.push(x); else groups.set(k, [x]); }
  let best: [string, T[]] | null = null;
  for (const e of groups) if (!best || e[1].length > best[1].length) best = e;
  return { key: best![0], items: best![1], groups: groups.size };
}

/** How long (ms) an answer sent from here hides its question; one Friday opens again later shows as usual. */
export const ANSWERED_HIDE_MS = 90_000;

/** The insights without the questions answered from here a moment ago (`answered`: question id -> time of the answer). */
export function withoutAnswered(d: Insights | null, answered: ReadonlyMap<string, number>, now: number): Insights | null {
  const gone = (id: string) => { const at = answered.get(id); return at !== undefined && now - at < ANSWERED_HIDE_MS; };
  return d && d.decisions.some((x) => gone(x.id)) ? { ...d, decisions: d.decisions.filter((x) => !gone(x.id)) } : d;
}
