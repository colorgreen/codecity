// The estate split (docs/contract.md, "Estate split: a package plan from Friday"): Friday's plan of an estate cut into
// smaller ones, the owner's decision per proposed estate (Zostaw / Zmień / Usuń), the instructions of a new version and
// the final order. Pure: shapes, parsing, button states, colours of the proposed estates. No DOM.

/** Friday refuses a package with fewer code files (pa_stages.assess_package_facts.MIN_FILES). */
export const SPLIT_MIN_FILES = 8;
/** Below this the action is not shown at all (a couple of files is no estate worth a plan). */
export const SPLIT_SHOW_FILES = 4;
export const MAX_NOTE = 2000;
export const MAX_ESTATE_NOTE = 1000;
export const MAX_REASONS = 3;

export type Risk = 'low' | 'medium' | 'high';
export type RowVerdict = 'keep' | 'change' | 'drop';

export interface SplitEstate {
  id: string; name: string; dir: string; responsibility: string; files: string[]; gate: string[]; why: string;
  origin: 'model' | 'kept'; fileCount: number; nloc: number; importsToRewrite: number; dependsOn: string[];
}
export interface SplitStep { step: number; estate: string; risk: Risk; why: string; after: string | null }
export interface SplitData {
  verdict: 'keep' | 'change'; summary: string; reasons: string[]; estates: SplitEstate[];
  core: { files: string[]; reason: string; fileCount: number; nloc: number };
  steps: SplitStep[]; moves: { from: string; to: string; estate: string }[]; cycles: string[][]; warnings: string[];
  unassigned: string[]; facts: { path: string; files: number; nloc: number; module: string };
}
/** An item of Friday's queue made from one estate of the plan (an issue once the runner filed it). */
export interface SplitIssue { id: number; state: string; number: number | null; title: string; url: string | null }
export interface SplitRow {
  /** Friday's assessment id, or `x-<file>` for an example plan from a local file */
  id: string; path: string; state: 'queued' | 'running' | 'done' | 'failed'; error: string | null; sha: string | null;
  atHead: boolean | null; verdict: 'keep' | 'change' | null; summary: string | null; example: boolean;
}
export interface SplitPlan extends SplitRow {
  data: SplitData | null; revision: number; revisions: string[]; newest: boolean;
  request: { note: string; estateNotes: { estate: string; verdict: RowVerdict; note: string }[] };
  issues: Record<string, SplitIssue>;
}
export interface SplitList {
  enabled: boolean; reason: string | null; ordersEnabled: boolean; ordersReason: string | null; avgUsd: number | null;
  /** the estate's package plans, the newest version of each, and the example plans */
  items: SplitRow[];
}
/** The owner's draft for a new version: a decision per row and one general note. */
export interface Draft { rows: Record<string, { verdict: RowVerdict; note: string }>; note: string }
export const emptyDraft = (): Draft => ({ rows: {}, note: '' });

export const VERDICT_PL: Record<RowVerdict, string> = { keep: 'Zostaw', change: 'Zmień', drop: 'Usuń' };
export const VERDICT_TIP: Record<RowVerdict, string> = {
  keep: 'Ten podział zostaje dokładnie taki w następnej wersji',
  change: 'Napisz, co zmienić w tym osiedlu',
  drop: 'Bez tego osiedla: jego pliki zostają w pakiecie (nie trafi do zlecenia)',
};
export const RISK_PL: Record<Risk, string> = { low: 'ryzyko małe', medium: 'ryzyko średnie', high: 'ryzyko duże' };
export const EXAMPLE_NOTE = 'przykład (bez Friday)';
export const EXAMPLE_REASON = 'To przykład zapisany w pliku: zlecić i poprawić można tylko plan przygotowany przez Friday.';

// -- the action on an estate's card -------------------------------------------------------------------------------------
export interface SplitAction { shown: boolean; enabled: boolean; label: string; sub: string | null; tip: string; open: SplitRow | null; run: boolean }

/** The plan the action opens instead of a new model call: being made, or finished for the current commit (Friday's
 *  first, then an example). */
export function existingPlan(items: readonly SplitRow[]): SplitRow | null {
  const ok = (r: SplitRow) => r.state === 'queued' || r.state === 'running' || (r.state === 'done' && r.atHead !== false);
  return items.find((r) => !r.example && ok(r)) ?? items.find((r) => r.example && r.state === 'done') ?? null;
}

/** "Podziel osiedle" for an estate of `files` code files: shown from SPLIT_SHOW_FILES, enabled from SPLIT_MIN_FILES
 *  where assessments are on; an existing plan opens (also an example where assessments are off). */
export function splitAction(files: number, list: SplitList | null, loading: boolean, busy: boolean): SplitAction {
  const base = { shown: files >= SPLIT_SHOW_FILES, enabled: false, label: 'Podziel osiedle', sub: null as string | null, tip: '', open: null as SplitRow | null, run: false };
  if (!base.shown) return base;
  if (loading) return { ...base, tip: 'Wczytuję…' };
  const have = list ? existingPlan(list.items) : null;
  if (busy || (have && !have.example && (have.state === 'queued' || have.state === 'running'))) return { ...base, run: true, open: have, enabled: !!have, sub: 'AI ocenia…', tip: 'Friday ocenia osiedle; kliknij, żeby zobaczyć postęp.' };
  if (have && have.state === 'done') {
    const sub = (have.example ? EXAMPLE_NOTE + ' · ' : '') + (have.verdict === 'keep' ? 'zostaw jak jest' : 'plan gotowy');
    return { ...base, enabled: true, open: have, sub, tip: `${have.summary ?? ''} Kliknij: plan podziału.`.trim() };
  }
  if (files < SPLIT_MIN_FILES) return { ...base, tip: `Za małe osiedle: podział ma sens od ${SPLIT_MIN_FILES} plików kodu (tu ${files}).`, sub: `od ${SPLIT_MIN_FILES} plików` };
  if (!list?.enabled) return { ...base, tip: list?.reason ?? 'Oceny osiedli są niedostępne.', sub: 'wyłączone' };
  const failed = list.items.find((r) => !r.example && r.state === 'failed');
  return { ...base, enabled: true, sub: failed ? 'poprzednio: nie udało się' : null,
    tip: 'AI we Friday proponuje mniejsze osiedla i co gdzie przenieść. Niczego nie zmienia w kodzie.' + (list.avgUsd != null ? ` Koszt modelu: średnio $${list.avgUsd.toFixed(2)}.` : '') };
}

// -- the plan's table ---------------------------------------------------------------------------------------------------
export interface PlanRow { estate: SplitEstate; step: SplitStep | null; color: number; issue: SplitIssue | null }

/** Categorical colours of the proposed estates (muted, distinct on the light model and in the night theme). */
export const ESTATE_COLORS = [0x2f7fd6, 0xd9822a, 0x3c9a5f, 0xb0468f, 0x7a5cc7, 0x1f9aa8, 0xc0453a, 0x8a7a2a];
export const estateColor = (i: number): number => ESTATE_COLORS[i % ESTATE_COLORS.length];

/** The proposed estates in step order (estates without a step last), each with its colour and its ordered issue. */
export function planRows(plan: Pick<SplitPlan, 'data' | 'issues'>): PlanRow[] {
  const d = plan.data;
  if (!d) return [];
  const step = new Map(d.steps.map((s) => [s.estate, s]));
  const order = [...d.estates].sort((a, b) => (step.get(a.id)?.step ?? 1e9) - (step.get(b.id)?.step ?? 1e9));
  return order.map((e, i) => ({ estate: e, step: step.get(e.id) ?? null, color: estateColor(i), issue: plan.issues[e.id] ?? null }));
}

/** Path of a file (before the split, or after it) -> the id of its proposed estate. */
export function estateOfPath(plan: Pick<SplitPlan, 'data'>, side: 'before' | 'after'): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of plan.data?.moves ?? []) out.set(side === 'before' ? m.from : m.to, m.estate);
  return out;
}

/** In "Po": the estate a path lies in (by the new directory), for files the moves do not name (a new `__init__.py`). */
export function estateOfDir(plan: Pick<SplitPlan, 'data'>, path: string): string | null {
  return plan.data?.estates.find((e) => path.startsWith(e.dir + '/'))?.id ?? null;
}

/** In "Po": the areas of the proposed estates (by their directory; a hovered row keeps only its own). */
export function newEstates<A extends { path: string }>(plan: Pick<SplitPlan, 'data'>, areas: readonly A[], hovered: string | null): A[] {
  const dirs = new Map((plan.data?.estates ?? []).map((e) => [e.dir, e.id]));
  return areas.filter((a) => dirs.has(a.path) && (!hovered || dirs.get(a.path) === hovered));
}

/** Area id -> the colour of its row (estate id -> colour, `planRows`), for the plates of the new estates in "Po". */
export function estateAreaColors(plan: Pick<SplitPlan, 'data'>, areas: readonly { id: string; path: string }[], color: ReadonlyMap<string, number>): Map<string, number> {
  const out = new Map<string, number>();
  for (const a of areas) {
    const e = plan.data?.estates.find((x) => x.dir === a.path);
    const c = e ? color.get(e.id) : undefined;
    if (c !== undefined) out.set(a.id, c);
  }
  return out;
}

/** The bar of a row's size: share of the biggest estate in lines (files are its label). */
export function sizeShare(e: Pick<SplitEstate, 'nloc'>, rows: readonly PlanRow[]): number {
  const max = Math.max(1, ...rows.map((r) => r.estate.nloc));
  return Math.max(0.04, Math.min(1, e.nloc / max));
}

/** Warnings in one line each: the cycles first in words, then the others (a cycle's own warning is not repeated). */
export function warningLines(d: Pick<SplitData, 'cycles' | 'warnings' | 'estates'>): string[] {
  const name = (id: string) => (id === 'core' ? 'rdzeń' : d.estates.find((e) => e.id === id)?.name ?? id);
  const cycles = d.cycles.map((c) => `Cykl: ${c.map(name).join(' ↔ ')} importują się nawzajem`);
  return [...cycles, ...d.warnings.filter((w) => !/^cykl zależności/i.test(w))];
}

// -- the owner's decisions ------------------------------------------------------------------------------------------
/** The decision of a row: set, switched off by a second click, the note kept. */
export function toggleRow(draft: Draft, id: string, v: RowVerdict): Draft {
  const cur = draft.rows[id];
  const rows = { ...draft.rows };
  if (cur?.verdict === v) delete rows[id];
  else rows[id] = { verdict: v, note: cur?.note ?? '' };
  return { ...draft, rows };
}
export function setRowNote(draft: Draft, id: string, note: string): Draft {
  const cur = draft.rows[id] ?? { verdict: 'change' as const, note: '' };
  return { ...draft, rows: { ...draft.rows, [id]: { ...cur, note: note.slice(0, MAX_ESTATE_NOTE) } } };
}

/** The rows' decisions as Friday's `estateNotes` (only estates of this version; a note only where written). */
export function estateNotes(draft: Draft, estates: readonly { id: string }[]): { estate: string; verdict: RowVerdict; note?: string }[] {
  const known = new Set(estates.map((e) => e.id));
  return Object.entries(draft.rows).filter(([id]) => known.has(id))
    .map(([estate, r]) => ({ estate, verdict: r.verdict, ...(r.note.trim() ? { note: r.note.trim() } : {}) }));
}

/** Is there any instruction for a new version (a decision or the general note)? */
export const hasInstruction = (d: Draft): boolean => !!d.note.trim() || Object.keys(d.rows).length > 0;
/** Rows that say "Zmień" without saying what. */
export const missingNotes = (d: Draft): string[] => Object.entries(d.rows).filter(([, r]) => r.verdict === 'change' && !r.note.trim()).map(([id]) => id);
/** Decisions that ask for another version (a change, a note): the plan cannot be approved as it is. */
export const asksForChange = (d: Draft): boolean => !!d.note.trim() || Object.values(d.rows).some((r) => r.verdict === 'change');

export interface Btn { enabled: boolean; reason: string | null }
export interface Buttons { revise: Btn; approve: Btn; options: string[] }

/** Which estates "Zatwierdź plan" orders: the rows not removed and not ordered yet, in step order. */
export function approveOptions(plan: Pick<SplitPlan, 'data' | 'issues'>, draft: Draft): string[] {
  return planRows(plan).filter((r) => !r.issue && draft.rows[r.estate.id]?.verdict !== 'drop').map((r) => r.estate.id);
}

/** "Popraw propozycję" and "Zatwierdź plan": enabled or why not. */
export function buttons(plan: SplitPlan, draft: Draft, list: Pick<SplitList, 'enabled' | 'reason' | 'ordersEnabled' | 'ordersReason'> | null, busy: boolean): Buttons {
  const options = approveOptions(plan, draft);
  const off = (reason: string): Btn => ({ enabled: false, reason });
  const common = plan.example ? EXAMPLE_REASON : plan.state !== 'done' ? 'Plan jeszcze się liczy.' : !plan.newest ? 'To starsza wersja: tylko do odczytu. Przejdź do najnowszej.'
    : busy ? 'Chwila, wysyłam…' : null;
  let revise: Btn, approve: Btn;
  if (common) revise = off(common);
  else if (!list?.enabled) revise = off(list?.reason ?? 'Oceny osiedli są wyłączone.');
  else if (!hasInstruction(draft)) revise = off('Najpierw zdecyduj przy osiedlach albo napisz uwagę.');
  else if (missingNotes(draft).length) revise = off('Przy „Zmień” napisz, co zmienić.');
  else revise = { enabled: true, reason: null };
  if (common) approve = off(common);
  else if (plan.data?.verdict !== 'change' || !plan.data.estates.length) approve = off('Plan zostawia osiedle, jakie jest: nie ma czego zlecić.');
  else if (!list?.ordersEnabled) approve = off(list?.ordersReason ?? 'Zlecanie jest wyłączone.');
  else if (asksForChange(draft)) approve = off('Masz polecenia zmian: najpierw popraw propozycję albo je wyczyść.');
  else if (!options.length) approve = off(Object.keys(plan.issues).length ? 'Wszystkie osiedla są już zlecone.' : 'Wszystkie osiedla usunięte: nie ma czego zlecić.');
  else approve = { enabled: true, reason: null };
  return { revise, approve, options };
}

/** The draft a version was made from, shown read-only on an older version ("Twoje polecenia"). */
export function draftOfRequest(req: SplitPlan['request']): Draft {
  const rows: Draft['rows'] = {};
  for (const n of req.estateNotes) rows[n.estate] = { verdict: n.verdict, note: n.note };
  return { rows, note: req.note };
}

// -- versions -----------------------------------------------------------------------------------------------------
export interface VersionTab { id: string; n: number; current: boolean; newest: boolean }
/** "Wersja 1 · 2 · 3": every version of the chain (only when there are several). */
export function versionTabs(plan: Pick<SplitPlan, 'id' | 'revisions'>): VersionTab[] {
  if (plan.revisions.length < 2) return [];
  return plan.revisions.map((id, i) => ({ id, n: i + 1, current: id === plan.id, newest: i === plan.revisions.length - 1 }));
}

export function issueText(i: SplitIssue): string {
  if (i.number !== null) return `#${i.number}` + (i.state === 'closed' ? ' · zamknięte' : '');
  return i.state === 'queued' || !i.state ? 'w kolejce' : i.state;
}

// -- normalisation --------------------------------------------------------------------------------------------------
type Loose = Record<string, unknown>;
const obj = (v: unknown): Loose => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Loose) : {});
const arr = (v: unknown): Loose[] => (Array.isArray(v) ? v.map(obj) : []);
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const int = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const intOr = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const risk = (v: unknown): Risk => (v === 'low' || v === 'high' ? v : 'medium');
const verdictOf = (v: unknown): RowVerdict | null => (v === 'keep' || v === 'change' || v === 'drop' ? v : null);

function row(v: unknown): SplitRow {
  const a = obj(v);
  return { id: String(a.id ?? ''), path: text(a.path), state: (['queued', 'running', 'done'] as const).find((s) => s === a.state) ?? 'failed',
    error: text(a.error) || null, sha: text(a.sha) || null, atHead: typeof a.atHead === 'boolean' ? a.atHead : null,
    verdict: a.verdict === 'keep' || a.verdict === 'change' ? a.verdict : null, summary: text(a.summary) || null, example: a.example === true };
}

export function normalizeSplitList(v: unknown): SplitList {
  const s = obj(v);
  return { enabled: s.enabled === true, reason: text(s.reason) || null, ordersEnabled: s.ordersEnabled === true, ordersReason: text(s.ordersReason) || null,
    avgUsd: intOr(s.avgUsd), items: arr(s.items).filter((x) => x.kind === 'package').map(row) };
}

function data(v: unknown): SplitData | null {
  const d = obj(v);
  if (!Object.keys(d).length) return null;
  const core = obj(d.core), facts = obj(d.facts);
  return {
    verdict: d.verdict === 'keep' ? 'keep' : 'change', summary: text(d.summary), reasons: texts(d.reasons),
    estates: arr(d.estates).map((e) => ({ id: text(e.id), name: text(e.name) || text(e.id), dir: text(e.dir), responsibility: text(e.responsibility),
      files: texts(e.files), gate: texts(e.gate), why: text(e.why), origin: e.origin === 'kept' ? 'kept' as const : 'model' as const, fileCount: int(e.fileCount) || texts(e.files).length,
      nloc: int(e.nloc), importsToRewrite: int(e.importsToRewrite), dependsOn: texts(e.dependsOn) })).filter((e) => e.id),
    core: { files: texts(core.files), reason: text(core.reason), fileCount: int(core.fileCount) || texts(core.files).length, nloc: int(core.nloc) },
    steps: arr(d.steps).map((s) => ({ step: int(s.step), estate: text(s.estate), risk: risk(s.risk), why: text(s.why), after: text(s.after) || null })),
    moves: arr(d.moves).map((m) => ({ from: text(m.from), to: text(m.to), estate: text(m.estate) })).filter((m) => m.from && m.to),
    cycles: Array.isArray(d.cycles) ? d.cycles.map(texts).filter((c) => c.length) : [], warnings: texts(d.warnings), unassigned: texts(d.unassigned),
    facts: { path: text(facts.path), files: int(facts.files), nloc: int(facts.nloc), module: text(facts.module) },
  };
}

export function normalizeSplitPlan(v: unknown): SplitPlan {
  const a = obj(v), req = obj(a.request), issues: Record<string, SplitIssue> = {};
  for (const [k, i] of Object.entries(obj(a.issues))) {
    const o = obj(i);
    issues[k] = { id: int(o.id), state: text(o.state) || 'queued', number: intOr(o.number), title: text(o.title), url: text(o.url) || null };
  }
  const revisions = Array.isArray(a.revisions) ? a.revisions.map((x) => String(x)) : [];
  const me = String(a.id ?? '');
  return { ...row(v), data: data(a.data), revision: int(a.revision) || 1, revisions: revisions.length ? revisions : [me], newest: a.newest !== false,
    request: { note: text(req.note), estateNotes: arr(req.estateNotes).flatMap((n) => { const vd = verdictOf(n.verdict); return vd ? [{ estate: text(n.estate), verdict: vd, note: text(n.note) }] : []; }) },
    issues };
}
