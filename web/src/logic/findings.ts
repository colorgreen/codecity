// "Do poprawy" on a building card (docs/contract.md, "Findings of a file"): one table of what the map found (smells) and
// what the AI proposed (options of the file's assessments), each with what was decided. Pure, no DOM.
import type { Smell } from '../types';
import { CLEANUP_PL, doLabel, orderOf, orderText, OPTION_PL, type Assessment, type AssessOption, type Cleanup } from './assess';

export interface FileIssue { number: number | null; title: string; state: 'open' | 'closed' | 'queued'; url: string | null; implement: boolean }
export interface FileFindings { canOrder: boolean; reason: string | null; ignored: string[]; issues: FileIssue[] }
/** What the owner does with a finding: fix = order the change, issue = only file it. */
export type FindingAction = 'fix' | 'issue' | 'ignore';
export type FindingTarget = { smellId: string } | { assessmentId: number; options: string[] };
export type FindingOrder = FindingTarget & { implement: boolean };

export interface FindingRow {
  key: string;
  tone: 'bad' | 'warn' | 'info';
  icon: string;
  /** the function, the file or the proposal */
  name: string;
  /** what is wrong, in a few words */
  what: string;
  line: number | null;
  /** value against its limit, drawn as a bar */
  value: number | null; limit: number | null;
  /** why and how (AI proposals), shown on demand */
  why: string | null; steps: string[];
  order: FindingTarget;
  /** the label of the button that orders the change ("Popraw" when absent) */
  go?: string;
  state: 'open' | 'ordered' | 'ignored';
  /** "zgłoszone · #12" */
  note: string | null;
}

export const smellKey = (s: Pick<Smell, 'kind' | 'file' | 'function'>): string => ['smell', s.kind, s.file, s.function ?? ''].join('|');
export const optionKey = (path: string, kind: string, title: string): string => ['option', path, kind, title].join('|').slice(0, 600);

const WHAT: Record<string, string> = {
  complexity: 'za złożona', size: 'za duży', cycle: 'cykl importów', layer: 'omija warstwę usług', coupling: 'import między miastami', tangle: 'splątane',
};
const num = (v: number | string | null): number | null => (typeof v === 'number' ? v : null);

/** One proposal of an assessment as a row: the same key and decision on the card and in the assessment's window. */
export function optionRow(path: string, a: Assessment, o: AssessOption, ignored: ReadonlySet<string>): FindingRow {
  const key = optionKey(path, o.kind, o.title), sent = orderOf(a, o.id);
  return { key, tone: 'info', icon: 'fix', name: o.title, what: OPTION_PL[o.kind] ?? o.kind, line: null, value: null, limit: null, why: o.why, steps: o.steps,
    order: { assessmentId: a.id, options: [o.id] }, go: doLabel(o.kind), state: sent ? 'ordered' : ignored.has(key) ? 'ignored' : 'open', note: sent ? orderText(sent) : null };
}

/** One cleanup of an assessment: decided like a proposal, ordered together with the others ticked (`cleanupOrder`). */
export function cleanupRow(path: string, a: Assessment, c: Cleanup, ignored: ReadonlySet<string>): FindingRow {
  const key = optionKey(path, c.kind, c.title), sent = orderOf(a, c.id);
  return { key, tone: 'info', icon: 'fix', name: c.title, what: CLEANUP_PL[c.kind] ?? c.kind, line: c.lines[0] ?? null, value: null, limit: null, why: c.fix, steps: [],
    order: { assessmentId: a.id, options: [c.id] }, state: sent ? 'ordered' : ignored.has(key) ? 'ignored' : 'open', note: sent ? orderText(sent) : null };
}
/** The ticked cleanups as one order: one issue, one PR. */
export const cleanupOrder = (a: Assessment, ids: string[]): FindingRow => ({ key: `cleanups|${a.id}`, tone: 'info', icon: 'fix', name: 'Porządki', what: `pozycji: ${ids.length}, razem w jednym PR`,
  line: null, value: null, limit: null, why: null, steps: [], order: { assessmentId: a.id, options: ids }, state: 'open', note: null });

/** Rows of the table: undecided first (worst first), then the ordered ones; ignored ones last. */
export function findingRows(path: string, smells: Smell[], done: Assessment[], f: FileFindings | null): FindingRow[] {
  const ignored = new Set(f?.ignored ?? []);
  const rows: FindingRow[] = [];
  for (const s of smells) {
    const key = smellKey(s), title = `Refaktor: ${s.title}`;
    const is = f?.issues.find((i) => i.state !== 'closed' && i.title.startsWith(title));
    rows.push({ key, tone: s.severity, icon: s.kind, name: s.function ?? (s.file === path ? '' : 'z ') + s.file.split('/').pop()!, what: WHAT[s.kind] ?? s.title, line: s.line,
      value: s.kind === 'complexity' || s.kind === 'size' ? num(s.value) : null, limit: num(s.limit), why: s.detail, steps: [],
      order: { smellId: s.id }, state: is ? 'ordered' : ignored.has(key) ? 'ignored' : 'open', note: is ? issueNote(is) : null });
  }
  const seen = new Set<string>();
  for (const a of done) for (const o of a.data?.options ?? []) {
    const row = optionRow(path, a, o, ignored);
    // the same proposal of an older question is told once
    if (seen.has(row.key)) continue;
    seen.add(row.key);
    // an option not recommended is an alternative, not a finding: it is decided in the assessment's window
    if (o.recommended || row.state === 'ordered') rows.push(row);
  }
  const st = { open: 0, ordered: 1, ignored: 2 }, tone = { bad: 0, warn: 1, info: 2 };
  const over = (r: FindingRow) => (r.value !== null && r.limit ? r.value / r.limit : 0);
  return rows.sort((x, y) => st[x.state] - st[y.state] || tone[x.tone] - tone[y.tone] || over(y) - over(x));
}

const issueNote = (i: FileIssue): string => (i.number !== null ? `#${i.number}` : 'w kolejce');
export const ISSUE_STATE: Record<FileIssue['state'], string> = { open: 'otwarte', closed: 'zamknięte', queued: 'w kolejce' };

/** Files grouped by estate, biggest group first: the rows of "Zależy od" and "Używają go". */
export function byEstate(files: readonly string[], areaOf: (b: string) => string | undefined): { areaId: string; files: string[] }[] {
  const m = new Map<string, string[]>();
  for (const f of files) { const a = areaOf(f) ?? ''; const l = m.get(a); if (l) l.push(f); else m.set(a, [f]); }
  return [...m].map(([areaId, l]) => ({ areaId, files: l })).sort((a, b) => b.files.length - a.files.length || (a.areaId < b.areaId ? -1 : 1));
}

type Loose = Record<string, unknown>;
export function normalizeFindings(v: unknown): FileFindings {
  const f = (v && typeof v === 'object' ? v : {}) as Loose;
  const str = (x: unknown) => (typeof x === 'string' ? x : '');
  return { canOrder: f.canOrder === true, reason: str(f.reason) || null, ignored: Array.isArray(f.ignored) ? f.ignored.filter((x): x is string => typeof x === 'string') : [],
    issues: (Array.isArray(f.issues) ? (f.issues as Loose[]) : []).map((i) => ({ number: typeof i.number === 'number' ? i.number : null, title: str(i.title),
      state: i.state === 'open' || i.state === 'queued' ? i.state : 'closed', url: /^https?:\/\//.test(str(i.url)) ? str(i.url) : null, implement: i.implement === true })) };
}
