// Work on a building (docs/contract.md, "Work on a building"): what the owner ordered from Code City and how far Friday
// got with it, as a mark on the building (scene/work.ts) and one line on its card. Pure, no DOM.

/** queued: waiting for Friday; running: Friday is changing the code; pr: its PR waits for review; failed: the newest
 * attempt failed; reported: an issue only (no change ordered), still open. */
export type WorkPhase = 'running' | 'failed' | 'pr' | 'queued' | 'reported';
export const WORK_PHASES: readonly WorkPhase[] = ['running', 'failed', 'pr', 'queued', 'reported'];

export interface WorkItem {
  number: number | null;
  title: string;
  url: string | null;
  phase: WorkPhase;
  pr: { number: number; url: string } | null;
  implement: boolean;
  /** `finding` (a row of "Do poprawy") or `assess-order` (an option of an assessment) */
  kind: string;
  orderedAt: string | null;
  updatedAt: string | null;
  files: string[];
  buildingIds: string[];
}

/** How a phase stands on the map: `site` = a construction site (scaffolding, crane), `sign` = only a notice board. */
export const WORK_STYLE: Record<WorkPhase, { color: number; label: string; mark: 'site' | 'sign'; legend: string }> = {
  // the map's signals only: blue = work in progress (paler while it waits), red = a problem
  running: { color: 0x3b78c4, label: 'Friday poprawia', mark: 'site', legend: 'Friday poprawia (żuraw się obraca)' },
  queued: { color: 0x8fb4e3, label: 'w kolejce', mark: 'site', legend: 'zlecona poprawka w kolejce Friday' },
  pr: { color: 0x2f5f9e, label: 'czeka na odbiór', mark: 'site', legend: 'gotowe, PR czeka na odbiór (zwykle stoi tu już rusztowanie PR-a)' },
  failed: { color: 0xd9433a, label: 'nie udało się', mark: 'site', legend: 'poprawka się nie udała' },
  reported: { color: 0xa9b2bd, label: 'zgłoszone, czeka', mark: 'sign', legend: 'tylko zgłoszone (issue), bez poprawki; w warstwie „Praca agentów”' },
};

type Loose = Record<string, unknown>;
const str = (x: unknown) => (typeof x === 'string' ? x : '');
const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const url = (x: unknown) => (/^https?:\/\//.test(str(x)) ? str(x) : null);

/** `GET .../work`, tolerant: unknown phases and malformed rows are dropped. */
export function normalizeWork(v: unknown): WorkItem[] {
  const items = v && typeof v === 'object' && Array.isArray((v as Loose).items) ? ((v as Loose).items as unknown[]) : [];
  const out: WorkItem[] = [];
  for (const raw of items) {
    if (!raw || typeof raw !== 'object') continue;
    const i = raw as Loose;
    const phase = WORK_PHASES.find((p) => p === i.phase);
    if (!phase) continue;
    const pr = i.pr && typeof i.pr === 'object' ? (i.pr as Loose) : null;
    const prNum = pr ? num(pr.number) : null;
    const list = (x: unknown) => (Array.isArray(x) ? x.filter((y): y is string => typeof y === 'string') : []);
    out.push({ number: num(i.number), title: str(i.title), url: url(i.url), phase,
      pr: pr && prNum !== null && url(pr.url) ? { number: prNum, url: url(pr.url)! } : null,
      implement: i.implement !== false, kind: str(i.kind), orderedAt: str(i.orderedAt) || null, updatedAt: str(i.updatedAt) || null,
      files: list(i.files), buildingIds: list(i.buildingIds) });
  }
  return out;
}

/** The one piece of work a building shows: the most pressing phase, then the newest order. */
export function workByBuilding(items: readonly WorkItem[]): Map<string, WorkItem> {
  const rank = (w: WorkItem) => WORK_PHASES.indexOf(w.phase);
  const newer = (a: WorkItem, b: WorkItem) => (a.orderedAt ?? '') > (b.orderedAt ?? '');
  const out = new Map<string, WorkItem>();
  for (const w of items) for (const id of w.buildingIds) {
    const cur = out.get(id);
    if (!cur || rank(w) < rank(cur) || (rank(w) === rank(cur) && newer(w, cur))) out.set(id, w);
  }
  return out;
}

/** The card's line: "Zleciłeś: #980 – Friday poprawia", with the link it leads to. */
export function workLine(w: WorkItem): { text: string; href: string | null; title: string } {
  const issue = w.number !== null ? `#${w.number}` : 'zgłoszenie';
  const what: Record<WorkPhase, string> = {
    queued: w.number !== null ? 'w kolejce, Friday zaraz zacznie' : 'w kolejce Friday, issue jeszcze niezałożone',
    running: 'Friday poprawia',
    pr: w.pr ? `PR #${w.pr.number} czeka na odbiór` : 'PR czeka na odbiór',
    failed: w.number !== null ? 'nie udało się' : 'nie udało się założyć issue',
    reported: 'zgłoszone, czeka (bez poprawki)',
  };
  const href = w.phase === 'pr' && w.pr ? w.pr.url : w.url;
  return { text: `Zleciłeś: ${issue} – ${what[w.phase]}`, href, title: w.title };
}

/** Height in pixels the crane keeps at least when the camera is far (readable on the overview and on a phone). */
export const MARK_MIN_PX = 20;
export const MARK_MAX_GROW = 6;
/** The lamp on the crane keeps at least this size in pixels: on the overview of a whole land it is what you see. */
export const LAMP_MIN_PX = 6;
/** The mast stays at least this wide on screen. */
export const MAST_MIN_PX = 1.5;

/** How much the marks grow at this zoom (pixels per metre): 1 near, up to MARK_MAX_GROW far away. */
export function markGrow(ppm: number, craneH: number): number {
  if (!(ppm > 0)) return 1;
  return Math.min(MARK_MAX_GROW, Math.max(1, MARK_MIN_PX / (craneH * ppm)));
}

/** Edge of the lamp in metres at this zoom: 0.6 m near, never under LAMP_MIN_PX on screen, at most 30 m. */
export function lampSize(ppm: number, grow: number): number {
  const near = 0.6 * grow;
  return ppm > 0 ? Math.min(30, Math.max(near, LAMP_MIN_PX / ppm)) : near;
}

export interface MarkPlace {
  /** the lot with a margin: where the fence stands */
  fence: { x: number; z: number; w: number; d: number };
  /** foot of the crane mast (north-east lot corner: the turn's yellow crane takes the south-west one) */
  mast: { x: number; z: number };
  /** crane height above the lot and jib length (metres, before growing) */
  height: number; jib: number;
}

/** Where the mark of a building stands: `top` = height of its model. Pure, for the tests. */
export function markPlace(b: { x: number; z: number; w: number; d: number }, top: number): MarkPlace {
  const m = 0.45;
  return { fence: { x: b.x - m, z: b.z - m, w: b.w + 2 * m, d: b.d + 2 * m },
    mast: { x: b.x + b.w + 0.35, z: b.z - 0.35 }, height: Math.max(top + 3.5, 7), jib: Math.max(b.w, b.d) * 0.9 + 1.6 };
}

/** Marks for the scene: building index and phase, buildings not on the drawn map skipped. */
export function workMarks(byBuilding: ReadonlyMap<string, WorkItem>, index: (id: string) => number | undefined): { bi: number; phase: WorkPhase }[] {
  const out: { bi: number; phase: WorkPhase }[] = [];
  for (const [id, w] of byBuilding) { const bi = index(id); if (bi !== undefined) out.push({ bi, phase: w.phase }); }
  return out;
}

/**
 * The marks on the clean map: work in progress and failures. `scaffolded` = buildings where the scaffolding of an open
 * PR stands already: finished work waiting in its PR gets no second crane there. An issue without a fix is nobody's
 * work yet: its board only with "Praca agentów".
 */
export function mapWorkMarks(byBuilding: ReadonlyMap<string, WorkItem>, index: (id: string) => number | undefined, scaffolded: ReadonlySet<number>, layers: { agents: boolean }): { bi: number; phase: WorkPhase }[] {
  return workMarks(byBuilding, index).filter((m) => (m.phase === 'pr' ? !scaffolded.has(m.bi) : m.phase !== 'reported' || layers.agents));
}
