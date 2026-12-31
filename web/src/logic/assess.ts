// Refactor assessments (docs/contract.md, "Refactor assessments: ordered here, made by Friday"):
// Friday's answer and what "Zleć wybrane" sends. No DOM here.

export type AssessKind = 'class' | 'function' | 'entity' | 'module';
export interface AssessElement { kind: AssessKind; path: string; symbol: string; line: number | null }
export interface AssessOrder { options: string[]; destination: string; draft: boolean; work: number | null; issue: number | null }
export interface AssessRow extends AssessElement {
  id: number; number: number | null; focus: string; state: 'queued' | 'running' | 'done' | 'failed'; error: string | null;
  /** the assessed file is still the same as at the current commit; null when not known */
  atHead: boolean | null;
  verdict: 'keep' | 'change' | null; summary: string | null; orders: AssessOrder[];
}
export interface AssessOption {
  id: string; kind: string; title: string; responsibility: string | null; why: string; steps: string[];
  effort: string; risk: string; migration: boolean; recommended: boolean;
  move: { dir: string; before: number; after: number; mutual: boolean } | null;
  /** the lines that call for a design pattern */
  lines: number[];
}
/** Where a responsibility belongs: here, in a unit of its own, in another domain. */
export type Fit = 'stay' | 'extract' | 'move';
export interface Responsibility { id: string; name: string; description: string; fit: Fit | null; reason: string; nloc: number | null }
/** A small fix without a redesign, ordered together with others. */
export interface Cleanup { id: string; kind: string; title: string; fix: string; lines: number[] }
export interface AssessData {
  reasons: { text: string; line: number | null }[];
  responsibilities: Responsibility[];
  matrix: { name: string; line: number | null; cc: number | null; responsibilities: string[]; evidence: string }[];
  options: AssessOption[];
  /** null: made before Friday judged each responsibility (no `fit` either) */
  cleanups: Cleanup[] | null;
}
export interface Assessment extends AssessRow { data: AssessData | null }
export interface AssessList { enabled: boolean; reason: string | null; avgUsd: number | null; items: AssessRow[] }
/** Body of `POST .../assessments`; `prId`: the code of that PR instead of the map's commit. */
export interface AssessRequest extends AssessElement { focus: string; refresh: boolean; prId?: string }

export const KIND_PL: Record<AssessKind, string> = { class: 'klasa', function: 'funkcja', entity: 'encja', module: 'cały plik' };
export const OPTION_PL: Record<string, string> = {
  extract_class: 'wydziel klasę', strategy: 'strategia', port: 'port / interfejs', move_domain: 'inna domena', new_domain: 'nowa domena',
  split_function: 'podziel funkcję', split_entity: 'podziel encję', value_object: 'obiekt wartości', separate_contract: 'osobny kontrakt API',
  state: 'stan', visitor: 'wizytor', adapter: 'adapter', factory: 'fabryka', decorator: 'dekorator', facade: 'fasada', template_method: 'metoda szablonowa',
};
/** The button that orders an option: what will happen, not a general "Popraw". */
const DO_PL: Record<string, string> = { extract_class: 'Wydziel', move_domain: 'Przenieś', new_domain: 'Przenieś', split_function: 'Podziel', split_entity: 'Podziel', separate_contract: 'Rozdziel' };
export const doLabel = (kind: string): string => DO_PL[kind] ?? 'Zastosuj';
export const FIT_PL: Record<Fit, string> = { stay: 'zostaw', extract: 'warto wydzielić', move: 'przenieś do innej domeny' };
export const CLEANUP_PL: Record<string, string> = {
  duplicate_literal: 'powtórzony literał', magic_number: 'magiczna liczba', duplicate_code: 'duplikat kodu', dead_code: 'martwy kod',
  nested_conditions: 'zagnieżdżone warunki', long_parameters: 'za dużo parametrów', flag_argument: 'flaga w parametrze', unclear_name: 'myląca nazwa',
};
/** What the parts of an element are called, for `plural`. */
export const PARTS_PL: Record<AssessKind, [string, string, string]> = {
  class: ['funkcja', 'funkcje', 'funkcji'], module: ['funkcja', 'funkcje', 'funkcji'], function: ['blok', 'bloki', 'bloków'], entity: ['pole', 'pola', 'pól'],
};
export const EFFORT_PL: Record<string, string> = { low: 'koszt mały', medium: 'koszt średni', high: 'koszt duży' };
export const RISK_PL: Record<string, string> = { low: 'ryzyko małe', medium: 'ryzyko średnie', high: 'ryzyko duże' };

/** The newest full assessment of the whole file: what the building card shows ("Przebudowa"). Answers to the narrow
 *  questions asked before 2026-12-30 (`focus`) stay in the window's list. */
export const fullOf = (items: readonly AssessRow[]): AssessRow | null => items.find((a) => a.kind === 'module' && !a.focus) ?? null;

/** Options by the responsibility they are about, the recommended ones first; those about the whole element under null. */
export function optionsOf(d: AssessData, id: string | null): AssessOption[] {
  const known = new Set(d.responsibilities.map((r) => r.id));
  return d.options.filter((o) => (o.responsibility !== null && known.has(o.responsibility) ? o.responsibility : null) === id)
    .sort((x, y) => Number(y.recommended) - Number(x.recommended));
}

export const waiting = (a: Pick<AssessRow, 'state'>): boolean => a.state === 'queued' || a.state === 'running';
export const elementName = (e: AssessElement): string => e.symbol || e.path.split('/').pop()!;
export const elementKey = (e: AssessElement): string => `${e.kind}|${e.symbol}`;

/** An assessment that answers the question already: being made, or finished for the current commit. */
export function answered(items: AssessRow[], e: AssessElement, focus: string, number: number | null): AssessRow | null {
  const a = items.find((x) => elementKey(x) === elementKey(e) && x.focus === focus && x.number === number);
  return a && (waiting(a) || (a.state === 'done' && a.atHead !== false)) ? a : null;
}

export const orderOf = (a: AssessRow, option: string): AssessOrder | null => a.orders.find((o) => o.options.includes(option)) ?? null;
export function orderText(o: AssessOrder): string {
  if (o.draft) return 'w recenzji mapy kodu';
  return o.destination === 'issue' ? 'zlecone we Friday' : `poprawka zlecona · praca #${o.work ?? '?'}`;
}

// -- normalisation of the server's answers ---------------------------------------------------------------------------
type Loose = Record<string, unknown>;
const obj = (v: unknown): Loose => (v && typeof v === 'object' ? (v as Loose) : {});
const arr = (v: unknown): Loose[] => (Array.isArray(v) ? v.map(obj) : []);
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const nums = (v: unknown): number[] => (Array.isArray(v) ? v.filter((x): x is number => typeof x === 'number' && Number.isFinite(x)) : []);
const numOr = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function row(v: unknown): AssessRow {
  const a = obj(v), kind = text(a.kind) as AssessKind;
  return { id: Number(a.id) || 0, number: numOr(a.number), kind: kind in KIND_PL ? kind : 'module', path: text(a.path), symbol: text(a.symbol), line: numOr(a.line),
    focus: text(a.focus), state: (['queued', 'running', 'done'] as const).find((s) => s === a.state) ?? 'failed', error: text(a.error) || null,
    atHead: typeof a.atHead === 'boolean' ? a.atHead : null, verdict: a.verdict === 'keep' || a.verdict === 'change' ? a.verdict : null, summary: text(a.summary) || null,
    orders: arr(a.orders).map((o) => ({ options: texts(o.options), destination: text(o.destination), draft: o.draft === true, work: numOr(o.work), issue: numOr(o.issue) })) };
}

/** What still waits for the owner on an assessed file: recommended options and cleanups neither ordered nor ignored. */
export interface AssessMark { id: number; path: string; buildingId: string; options: number; cleanups: number; open: number; atHead: boolean | null }
export function normalizeMarks(v: unknown): AssessMark[] {
  return arr(obj(v).items).map((m) => ({ id: Number(m.id) || 0, path: text(m.path), buildingId: text(m.buildingId), options: Number(m.options) || 0, cleanups: Number(m.cleanups) || 0,
    open: Number(m.open) || 0, atHead: typeof m.atHead === 'boolean' ? m.atHead : null })).filter((m) => m.id && m.buildingId);
}

export function normalizeAssessList(v: unknown): AssessList {
  const s = obj(v);
  return { enabled: s.enabled === true, reason: text(s.reason) || null, avgUsd: numOr(s.avgUsd), items: arr(s.items).map(row) };
}

export function normalizeAssessment(v: unknown): Assessment {
  const d = obj(v).data ? obj(obj(v).data) : null;
  return { ...row(v), data: d && {
    reasons: arr(d.reasons).map((r) => ({ text: text(r.text), line: numOr(r.line) })),
    responsibilities: arr(d.responsibilities).map((r) => ({ id: text(r.id), name: text(r.name), description: text(r.description),
      fit: (['stay', 'extract', 'move'] as const).find((f) => f === r.fit) ?? null, reason: text(r.reason), nloc: numOr(r.nloc) })),
    matrix: arr(d.matrix).map((m) => ({ name: text(m.name), line: numOr(m.line), cc: numOr(m.cc), responsibilities: texts(m.responsibilities), evidence: text(m.evidence) })),
    options: arr(d.options).map((o) => {
      const m = o.move ? obj(o.move) : null;
      return { id: text(o.id), kind: text(o.kind), title: text(o.title), responsibility: text(o.responsibility) || null, why: text(o.why), steps: texts(o.steps),
        effort: text(o.effort), risk: text(o.risk), migration: o.migration === true, recommended: o.recommended === true, lines: nums(o.lines),
        move: m && { dir: text(m.dir), before: Number(m.before) || 0, after: Number(m.after) || 0, mutual: m.mutual === true } };
    }),
    cleanups: Array.isArray(d.cleanups) ? arr(d.cleanups).map((c) => ({ id: text(c.id), kind: text(c.kind), title: text(c.title), fix: text(c.fix), lines: nums(c.lines) })) : null } };
}
