// "Zapytaj o ten element" (docs/contract.md, "Questions about the code"): what the question is about, the conversation as
// the server sends it, and the answer's light markdown as blocks. Pure.
import type { AskInput } from './ask';

/** The place a question is about: a file or a directory (null: the pull request as a whole), in the open PR or on the map. */
export interface QuestionTarget { path: string | null; line: number | null; label: string; title: string; prId: string | null }
export interface QuestionMessage { id: number; role: 'user' | 'assistant'; text: string; about: string | null; pending: boolean; createdAt: string }
export interface Conversation { enabled: boolean; reason: string | null; thread: number | null; pending: boolean; messages: QuestionMessage[] }
export interface QuestionBody { question: string; path?: string; line?: number; label?: string; prId?: string; thread?: number }

export const QUESTION_MAX = 4000;
export const targetKey = (t: QuestionTarget): string => `${t.prId ?? ''}|${t.path ?? ''}|${t.label}`;

const short = (p: string): string => p.split('/').filter(Boolean).pop() ?? p;

/** What a question from here would be about; null when nothing with a place in the code is selected and no PR is open.
 *  `link`: a selected dependency (its two ends). */
export function questionTarget(x: AskInput, link: { from: string; to: string; count: number } | null = null): QuestionTarget | null {
  const prId = x.pr && x.pr.number !== null ? x.pr.id : null;
  const t = (path: string, label: string, title: string, line: number | null = null): QuestionTarget => ({ path, line, label, title, prId });
  if (link) return t(link.from, `zależność ${link.from} → ${link.to}${link.count > 1 ? ` (${link.count} importów)` : ''}`, `${short(link.from)} → ${short(link.to)}`);
  if (x.event?.file) return t(x.event.file, `uwaga „${x.event.title}”`, x.event.title, x.event.line);
  if (x.building) {
    const line = x.lines?.from ?? x.symbol?.line ?? null;
    return t(x.building.path, x.symbol ? `${x.symbol.name}` : '', x.symbol ? `${x.symbol.name} · ${short(x.building.path)}` : short(x.building.path), line);
  }
  if (x.shape) return t(x.shape.file, `${x.shape.kind} ${x.shape.name}`, x.shape.name, x.shape.line);
  if (x.endpoint?.file) return t(x.endpoint.file, `endpoint ${x.endpoint.method} ${x.endpoint.path}`, `${x.endpoint.method} ${x.endpoint.path}`);
  if (x.gate?.file) return t(x.gate.file, `grupa endpointów ${x.gate.name}`, x.gate.name);
  if (x.flow && x.flow.from.includes('/')) return t(x.flow.from, `zależność ${x.flow.from} → ${x.flow.to}`, `${short(x.flow.from)} → ${short(x.flow.to)}`);
  if (x.area) return t(x.area.path, 'katalog', short(x.area.path));
  return prId ? { path: null, line: null, label: '', title: `PR #${x.pr!.number}`, prId } : null;
}

/** The request of one question. A thread goes on by its id; in a PR the place is named again (its conversation is one). */
export function questionBody(t: QuestionTarget, question: string, thread: number | null): QuestionBody {
  return { question: question.trim(), ...(t.path ? { path: t.path } : {}), ...(t.line ? { line: t.line } : {}), ...(t.label ? { label: t.label.slice(0, 200) } : {}),
    ...(t.prId ? { prId: t.prId } : thread !== null ? { thread } : {}) };
}

export function normalizeConversation(v: unknown): Conversation {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const list = Array.isArray(o.messages) ? o.messages as Record<string, unknown>[] : [];
  return { enabled: o.enabled === true, reason: typeof o.reason === 'string' ? o.reason : null, thread: typeof o.thread === 'number' ? o.thread : null, pending: o.pending === true,
    messages: list.filter((m) => m && typeof m.text === 'string').map((m) => ({ id: Number(m.id) || 0, role: m.role === 'user' ? 'user' : 'assistant', text: String(m.text),
      about: typeof m.about === 'string' ? m.about : null, pending: m.pending === true, createdAt: typeof m.createdAt === 'string' ? m.createdAt : '' })) };
}

export type Inline = { t: 'text' | 'code' | 'bold'; v: string };
export type Block = { t: 'p'; parts: Inline[] } | { t: 'h'; parts: Inline[] } | { t: 'li'; parts: Inline[] } | { t: 'code'; lang: string; lines: string[] };

export function inline(s: string): Inline[] {
  const out: Inline[] = [];
  let at = 0;
  for (const m of s.matchAll(/`([^`]+)`|\*\*([^*]+)\*\*/g)) {
    if (m.index > at) out.push({ t: 'text', v: s.slice(at, m.index) });
    out.push(m[1] !== undefined ? { t: 'code', v: m[1] } : { t: 'bold', v: m[2].replaceAll('`', '') });
    at = m.index + m[0].length;
  }
  if (at < s.length) out.push({ t: 'text', v: s.slice(at) });
  return out;
}

/** The answer's markdown: paragraphs, headings, list items and fenced code; anything else stays text. */
export function blocks(text: string): Block[] {
  const out: Block[] = [];
  let para: string[] = [], code: { lang: string; lines: string[] } | null = null;
  const flush = () => { if (para.length) out.push({ t: 'p', parts: inline(para.join(' ')) }); para = []; };
  for (const l of text.split('\n')) {
    const fence = /^\s*```\s*([\w-]*)/.exec(l);
    if (fence) { if (code) { out.push({ t: 'code', ...code }); code = null; } else { flush(); code = { lang: fence[1], lines: [] }; } continue; }
    if (code) { code.lines.push(l); continue; }
    const li = /^\s*(?:[-*]|\d+[.)])\s+(.*)$/.exec(l), hd = /^#{1,6}\s+(.*)$/.exec(l);
    if (li) { flush(); out.push({ t: 'li', parts: inline(li[1]) }); } else if (hd) { flush(); out.push({ t: 'h', parts: inline(hd[1]) }); }
    else if (!l.trim()) flush();
    else para.push(l.trim());
  }
  flush();
  if (code) out.push({ t: 'code', ...code });
  return out;
}

/** `path/file.py:12` (or `path/file.py`, `file.py:3-9`) of a code span: the file and the line. */
export function codeRef(v: string): { path: string; line: number | null } | null {
  const m = /^([\w@./()[\]-]+\.\w+)(?::(\d+)(?:-\d+)?)?$/.exec(v);
  return m ? { path: m[1], line: m[2] ? Number(m[2]) : null } : null;
}
