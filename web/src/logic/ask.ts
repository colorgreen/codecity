// "Zgłoś do Friday" (docs/contract.md, "Prod mode", "Zgłoś do Friday"): the owner writes or dictates what he wants
// done, Code City adds what he is looking at as a short Polish preamble and, in prod mode, its server sends it to
// Friday's `POST /api/dictations`. No DOM here: the context chips, the transcript, the request and why it can't be sent.
import type { ProdStatus } from './prod';

export type AskSource = 'speech' | 'text';
/** One piece of context: `label` on the chip, `text` in the preamble. The owner may remove any of them. */
export interface AskChip { id: string; label: string; text: string; ref?: string }

/** What the owner is looking at, gathered from the app state (app/ask.ts). Every part is optional. */
export interface AskInput {
  project?: { name: string; ref: string; sha: string | null } | null;
  building?: { path: string; area: string | null; city: string | null } | null;
  /** a class or function picked in the search (its line) */
  symbol?: { name: string; line: number } | null;
  /** the lines lit in the inside view (a function, a finding) */
  lines?: { from: number; to: number } | null;
  area?: { path: string; city: string | null; buildings: number } | null;
  gate?: { name: string; endpoints: number; file: string | null } | null;
  endpoint?: { method: string; path: string; fn: string; file: string | null } | null;
  /** a road through a gate: the calling file */
  caller?: { file: string } | null;
  shape?: { name: string; kind: string; file: string; line: number | null } | null;
  flow?: { from: string; to: string } | null;
  event?: { title: string; file: string; line: number | null } | null;
  pr?: { id: string; number: number | null; title: string } | null;
}

export const ASK_TITLE = 'Zgłoś do Friday';
export const ASK_KEY = 'z';
export const PREAMBLE = 'Kontekst z Code City: ';
/** Friday cuts a dictation at this length (pa_stages.issuedraft.MAX_TRANSCRIPT); the server refuses longer ones. */
export const MAX_TRANSCRIPT = 16000;
export const DRAFT_LABEL = 'Przygotuj jako szkic';
export const DRAFT_TIP = 'Szybka wstępna implementacja: zobaczysz zmiany w kodzie i testy. Bez recenzji i poprawek, może być niepełna. Po zatwierdzeniu Friday dokończy ją normalnie.';
export const PROD_OFF = 'Tryb prod wyłączony: nic nie zostanie wysłane';
export const BLOCKED = 'Ten projekt jest dyskretny: zgłoszenia do Friday są wyłączone (ask_friday = false w konfiguracji).';
export const EMPTY = 'Napisz albo podyktuj, co Friday ma zrobić.';

const short = (path: string) => path.split('/').filter(Boolean).pop() ?? path;
const plural = (n: number, one: string, few: string, many: string) => {
  const m10 = n % 10, m100 = n % 100;
  return n === 1 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many;
};
const at = (file: string, line: number | null) => (line ? `${file}:${line}` : file);

/** The context chips in a fixed order: project, PR, the object, its details. */
export function askChips(x: AskInput): AskChip[] {
  const out: AskChip[] = [];
  const add = (id: string, label: string, text: string, ref?: string) => out.push({ id, label, text, ...(ref ? { ref } : {}) });
  if (x.project) {
    const ver = [x.project.ref, x.project.sha ? x.project.sha.slice(0, 7) : null].filter(Boolean).join(', ');
    add('project', `Projekt: ${x.project.name}`, `projekt ${x.project.name}${ver ? ` (${ver})` : ''}`);
  }
  if (x.pr) {
    const n = x.pr.number !== null ? `#${x.pr.number}` : x.pr.id;
    add('pr', `PR ${n}`, `PR ${n} „${x.pr.title}”`, x.pr.id);
  }
  if (x.building) {
    const where = [x.building.area ? `osiedle ${x.building.area}` : null, x.building.city ? `wyspa ${x.building.city}` : null].filter(Boolean).join(', ');
    add('file', `Plik: ${short(x.building.path)}`, `plik ${x.building.path}${where ? ` (${where})` : ''}`, x.building.path);
  }
  if (x.symbol) add('symbol', `${x.symbol.name} :${x.symbol.line}`, `klasa lub funkcja ${x.symbol.name} w linii ${x.symbol.line}`, `${x.symbol.name}:${x.symbol.line}`);
  if (x.lines) {
    const r = x.lines.to > x.lines.from ? `linie ${x.lines.from}-${x.lines.to}` : `linia ${x.lines.from}`;
    add('lines', r.replace('linie', 'Linie').replace('linia', 'Linia'), r);
  }
  if (x.area) {
    const n = x.area.buildings;
    const facts = [`${n} ${plural(n, 'budynek', 'budynki', 'budynków')}`, x.area.city ? `wyspa ${x.area.city}` : null].filter(Boolean).join(', ');
    add('area', `Osiedle: ${short(x.area.path) || x.area.path}`, `osiedle ${x.area.path} (${facts})`, x.area.path);
  }
  if (x.gate) {
    const n = x.gate.endpoints;
    add('gate', `Brama: ${x.gate.name}`, `brama ${x.gate.name} (${n} ${plural(n, 'endpoint', 'endpointy', 'endpointów')}${x.gate.file ? `, plik ${x.gate.file}` : ''})`, x.gate.name);
  }
  if (x.endpoint) {
    const e = x.endpoint;
    add('endpoint', `${e.method} ${e.path}`, `endpoint ${e.method} ${e.path} (funkcja ${e.fn}${e.file ? ` w pliku ${e.file}` : ''})`, `${e.method} ${e.path}`);
  }
  if (x.caller) add('caller', `Woła: ${short(x.caller.file)}`, `wywołanie z pliku ${x.caller.file}`);
  if (x.shape) add('shape', `Dane: ${x.shape.name}`, `kształt danych ${x.shape.name} (${x.shape.kind}, ${at(x.shape.file, x.shape.line)})`, x.shape.name);
  if (x.flow) add('flow', `${short(x.flow.from)} → ${short(x.flow.to)}`, `zależność osiedla ${x.flow.from} od osiedla ${x.flow.to}`, `${x.flow.from}>${x.flow.to}`);
  if (x.event) add('event', `Uwaga: ${x.event.title.length > 28 ? x.event.title.slice(0, 27) + '…' : x.event.title}`, `uwaga „${x.event.title}” (${at(x.event.file, x.event.line)})`, at(x.event.file, x.event.line));
  return out;
}

/** The transcript sent to Friday: the preamble of the chips left (if any), an empty line, the owner's text. */
export function composeTranscript(chips: AskChip[], text: string): string {
  const body = text.trim();
  if (!chips.length) return body;
  return `${PREAMBLE}${chips.map((c) => c.text).join('; ')}.\n\n${body}`;
}

/** The body Code City's server forwards to Friday (`app` is filled in by the server; shown here for the preview). */
export interface AskBody { app: string; transcript: string; source: AskSource; draft: boolean }
export function askBody(app: string | null, chips: AskChip[], text: string, source: AskSource, draft: boolean): AskBody {
  return { app: app ?? '(nazwa projektu w Friday)', transcript: composeTranscript(chips, text), source, draft };
}

/** What the window may do now: send, or not and why (`reason` on the button, `detail` under it). */
export interface AskState { canSend: boolean; reason: string | null; detail: string | null }
export function askState(o: { status: ProdStatus | null; projectAsk: boolean | undefined; prodOn: boolean; text: string; chips: AskChip[]; busy: boolean }): AskState {
  if (o.status?.ask?.blocked || o.projectAsk === false) return { canSend: false, reason: BLOCKED, detail: null };
  if (!o.prodOn) {
    const why = o.status?.ask?.reason ?? o.status?.reason ?? null;
    return { canSend: false, reason: PROD_OFF, detail: o.status?.available ? 'Włącz „Tryb prod” w rogu ekranu, żeby wysłać.' : why };
  }
  if (o.status?.ask && !o.status.ask.enabled) return { canSend: false, reason: o.status.ask.reason ?? PROD_OFF, detail: null };
  if (!o.text.trim()) return { canSend: false, reason: EMPTY, detail: null };
  if (composeTranscript(o.chips, o.text).length > MAX_TRANSCRIPT) return { canSend: false, reason: `Zgłoszenie jest za długie: najwyżej ${MAX_TRANSCRIPT} znaków.`, detail: null };
  if (o.busy) return { canSend: false, reason: 'Wysyłam…', detail: null };
  return { canSend: true, reason: null, detail: null };
}

/** What happens to the request in Friday (shown above the button). Typed text only files the issue; dictation is
 *  also implemented right away (pa_stages.dictation). */
export function askEffect(source: AskSource, draft: boolean): string {
  const base = 'Friday zamieni to w zgłoszenie (szkic modelu), a jego runner założy issue na GitHubie.';
  if (draft) return base + ' Potem przygotuje szybki szkic implementacji do Twojej oceny.';
  return base + (source === 'speech' ? ' Podyktowane zgłoszenie Friday od razu zleca do realizacji.' : ' Wpisane zgłoszenie czeka w Friday, aż zlecisz jego realizację.');
}

/** The log target of a request (`prod_actions.target`): the object it is about. */
export function askTarget(chips: AskChip[]): string {
  const ref = (id: string) => chips.find((x) => x.id === id)?.ref;
  const file = ref('file'), sym = ref('symbol');
  if (file) return `file:${file}${sym ? '#' + sym : ''}`.slice(0, 120);
  for (const id of ['endpoint', 'gate', 'area', 'shape', 'flow', 'event', 'pr']) {
    const r = ref(id);
    if (r) return `${id}:${r}`.slice(0, 120);
  }
  return 'project';
}

/** Joins a recognised phrase to the text: one space between, none at the start. */
export function joinSpeech(text: string, phrase: string): string {
  const p = phrase.trim();
  if (!p) return text;
  if (!text.trim()) return p.charAt(0).toUpperCase() + p.slice(1);
  return /\s$/.test(text) ? text + p : text + ' ' + p;
}
