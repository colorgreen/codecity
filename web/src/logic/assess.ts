// Refactor assessments (docs/contract.md, "Refactor assessments: ordered here, made by Friday"): the elements of a file
// that can be assessed, the questions, Friday's answer and what "Zleć wybrane" sends. No DOM here.
import type { Shape } from '../types';
import { costText, PROD_OFF_TIP, type ProdPlan, type ProdStatus } from './prod';
import type { SymbolIndex } from './search';

export type AssessKind = 'class' | 'function' | 'entity' | 'module';
export interface AssessElement { kind: AssessKind; path: string; symbol: string; line: number | null }
export interface AssessOrder { options: string[]; destination: string; draft: boolean; work: number | null; issue: number | null }
export interface AssessRow extends AssessElement {
  id: number; number: number | null; focus: string; state: 'queued' | 'running' | 'done' | 'failed'; error: string | null;
  /** the assessed commit is still the current one; null when not known */
  atHead: boolean | null;
  verdict: 'keep' | 'change' | null; summary: string | null; orders: AssessOrder[];
}
export interface AssessOption {
  id: string; kind: string; title: string; responsibility: string | null; why: string; steps: string[];
  effort: string; risk: string; migration: boolean; recommended: boolean;
  move: { dir: string; before: number; after: number; mutual: boolean } | null;
}
export interface AssessData {
  reasons: { text: string; line: number | null }[];
  responsibilities: { id: string; name: string; description: string }[];
  matrix: { name: string; line: number | null; cc: number | null; responsibilities: string[]; evidence: string }[];
  options: AssessOption[];
}
export interface Assessment extends AssessRow { data: AssessData | null }
export interface AssessList { enabled: boolean; reason: string | null; avgUsd: number | null; items: AssessRow[] }
/** Body of `POST .../assessments`; `prId`: the code of that PR instead of the map's commit. */
export interface AssessRequest extends AssessElement { focus: string; refresh: boolean; prId?: string }

export const KIND_PL: Record<AssessKind, string> = { class: 'klasa', function: 'funkcja', entity: 'encja', module: 'cały plik' };
export const OPTION_PL: Record<string, string> = {
  extract_class: 'wydziel klasę', strategy: 'strategia', port: 'port / interfejs', move_domain: 'inna domena', new_domain: 'nowa domena',
  split_function: 'podziel funkcję', split_entity: 'podziel encję', value_object: 'obiekt wartości', separate_contract: 'osobny kontrakt API',
};
export const EFFORT_PL: Record<string, string> = { low: 'koszt mały', medium: 'koszt średni', high: 'koszt duży' };
export const RISK_PL: Record<string, string> = { low: 'ryzyko małe', medium: 'ryzyko średnie', high: 'ryzyko duże' };

export interface Question { focus: string; label: string }
export const FULL: Question = { focus: '', label: 'Oceń i zaproponuj refaktor' };
const MOVE: Question = { focus: 'move_domain', label: 'Przenieś do innej domeny…' };
const EXTRACT: Question = { focus: 'extract_class', label: 'Rozbij na mniejsze klasy…' };
export const QUESTIONS: Record<AssessKind, Question[]> = {
  class: [FULL, EXTRACT, MOVE], module: [FULL, EXTRACT, MOVE],
  function: [FULL, { focus: 'split_function', label: 'Rozbij funkcję…' }, MOVE],
  entity: [FULL, { focus: 'split_entity', label: 'Rozbij encję na mniejsze…' }, MOVE],
};

export const waiting = (a: Pick<AssessRow, 'state'>): boolean => a.state === 'queued' || a.state === 'running';
export const elementName = (e: AssessElement): string => e.symbol || e.path.split('/').pop()!;
export const elementKey = (e: AssessElement): string => `${e.kind}|${e.symbol}`;

/** What can be assessed in a file: the whole file, its data entities, classes, functions and methods in code order. */
export function elementsOf(path: string, symbols: SymbolIndex | null, shapes: Pick<Shape, 'name' | 'file' | 'line' | 'kind'>[]): AssessElement[] {
  const out: AssessElement[] = [{ kind: 'module', path, symbol: '', line: null }];
  const entities = shapes.filter((s) => s.file === path);
  for (const s of entities) out.push({ kind: 'entity', path, symbol: s.name, line: s.line });
  const shaped = new Set(entities.map((s) => s.name));
  const fi = symbols ? symbols.files.findIndex(([p]) => p === path) : -1;
  const mine = fi < 0 ? [] : symbols!.symbols.filter((s) => s[2] === fi && !shaped.has(s[0]));
  const isClass = (k: string) => k === 'class' || k === 'interface';
  for (const [name, , , line] of mine.filter((s) => isClass(s[1]))) out.push({ kind: 'class', path, symbol: name, line });
  for (const [name, , , line] of mine.filter((s) => !isClass(s[1]))) out.push({ kind: 'function', path, symbol: name, line });
  return out;
}

/** The element chosen at first: the one picked in the search, else the only class or entity, else the whole file. */
export function firstElement(els: AssessElement[], picked: string | null): AssessElement {
  const byName = picked ? els.find((e) => e.symbol === picked) : undefined;
  const big = els.filter((e) => e.kind === 'class' || e.kind === 'entity');
  return byName ?? (big.length === 1 ? big[0] : els[0]);
}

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

/** The chosen options as markdown: what the owner copies when prod mode is off. */
export function orderMarkdown(a: Assessment, ids: string[], note: string): string {
  const lines = [`# Refaktor: ${elementName(a)}`, '', `**Miejsce:** \`${a.path}${a.line ? ':' + a.line : ''}\``, `**Ocena:** ${a.summary ?? ''}`, '', '**Do zrobienia:**'];
  for (const o of a.data?.options.filter((x) => ids.includes(x.id)) ?? []) {
    lines.push(`- **${o.title}**${o.why ? ': ' + o.why : ''}`, ...o.steps.map((s) => `  - ${s}`));
    if (o.migration) lines.push('  - Wymaga migracji zapisanych danych.');
  }
  if (note.trim()) lines.push('', `**Polecenie:** ${note.trim()}`);
  return [...lines, '', 'Zachowanie bez zmian, dotychczasowe testy przechodzą.'].join('\n');
}

/** "Zleć wybrane we Friday" (prod mode): one item in Friday's queue, an issue on GitHub. */
export function assessPlan(a: Assessment, ids: string[], note: string, implement: boolean, s: ProdStatus | null): ProdPlan {
  const title = 'Zleć refaktor w Friday';
  if (!s?.available) return { title, steps: [], localReason: s?.reason ?? PROD_OFF_TIP };
  const names = a.data?.options.filter((o) => ids.includes(o.id)).map((o) => o.title) ?? [];
  if (!names.length) return { title, steps: [], localReason: 'Wybierz co najmniej jedną opcję.' };
  return { title, localReason: null, steps: [{ kind: 'assess-order', body: { assessmentId: a.id, options: ids, note: note.trim(), implement },
    title: `Refaktor ${elementName(a)}: ${names.join('; ')}`,
    effect: 'Friday doda jedno zgłoszenie do kolejki, a runner założy z niego issue na GitHubie' + (implement ? ' i od razu zleci implementację (osobny PR z recenzją).' : '.'),
    cost: implement ? costText(s.costs, 'implement', 'implementację') ?? 'Implementacja kosztuje: model pisze kod.' : 'Teraz bez kosztu modelu.',
    link: s.guiUrl ? s.guiUrl.replace(/\/decisions$/, '/items') : null }] };
}

// -- normalisation of the server's answers ---------------------------------------------------------------------------
type Loose = Record<string, unknown>;
const obj = (v: unknown): Loose => (v && typeof v === 'object' ? (v as Loose) : {});
const arr = (v: unknown): Loose[] => (Array.isArray(v) ? v.map(obj) : []);
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const numOr = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function row(v: unknown): AssessRow {
  const a = obj(v), kind = text(a.kind) as AssessKind;
  return { id: Number(a.id) || 0, number: numOr(a.number), kind: kind in KIND_PL ? kind : 'module', path: text(a.path), symbol: text(a.symbol), line: numOr(a.line),
    focus: text(a.focus), state: (['queued', 'running', 'done'] as const).find((s) => s === a.state) ?? 'failed', error: text(a.error) || null,
    atHead: typeof a.atHead === 'boolean' ? a.atHead : null, verdict: a.verdict === 'keep' || a.verdict === 'change' ? a.verdict : null, summary: text(a.summary) || null,
    orders: arr(a.orders).map((o) => ({ options: texts(o.options), destination: text(o.destination), draft: o.draft === true, work: numOr(o.work), issue: numOr(o.issue) })) };
}

export function normalizeAssessList(v: unknown): AssessList {
  const s = obj(v);
  return { enabled: s.enabled === true, reason: text(s.reason) || null, avgUsd: numOr(s.avgUsd), items: arr(s.items).map(row) };
}

export function normalizeAssessment(v: unknown): Assessment {
  const d = obj(v).data ? obj(obj(v).data) : null;
  return { ...row(v), data: d && {
    reasons: arr(d.reasons).map((r) => ({ text: text(r.text), line: numOr(r.line) })),
    responsibilities: arr(d.responsibilities).map((r) => ({ id: text(r.id), name: text(r.name), description: text(r.description) })),
    matrix: arr(d.matrix).map((m) => ({ name: text(m.name), line: numOr(m.line), cc: numOr(m.cc), responsibilities: texts(m.responsibilities), evidence: text(m.evidence) })),
    options: arr(d.options).map((o) => {
      const m = o.move ? obj(o.move) : null;
      return { id: text(o.id), kind: text(o.kind), title: text(o.title), responsibility: text(o.responsibility) || null, why: text(o.why), steps: texts(o.steps),
        effort: text(o.effort), risk: text(o.risk), migration: o.migration === true, recommended: o.recommended === true,
        move: m && { dir: text(m.dir), before: Number(m.before) || 0, after: Number(m.after) || 0, mutual: m.mutual === true } };
    }) } };
}
