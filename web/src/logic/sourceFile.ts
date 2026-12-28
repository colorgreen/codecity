// The whole source of one file for the inside of a building. `GET .../source` without `line` answers the first lines
// of the file (the server caps that at 3000) and with `line` and `context` a window of at most 2 x 1000 + 1 lines,
// and it does not say how long the file is. So the file is read in chunks: the first answer, then windows that start
// right after what is known, until an answer comes back short (the end of the file) or a cap is reached. The changed
// lines of a PR are marked from the diff hunks of the change card, and only where the text of this version agrees.
// Pure: the fetch is injected.

export interface Chunk { start: number; lines: string[] }

/** The server's caps (server/codecity/server.py `source`): the first answer and the half window. */
export const FIRST_CAP = 3000;
export const CONTEXT_MAX = 1000;
/** Lines the client reads at most (a generated file can be huge; the rest is named, not shown). */
export const LINES_CAP = 12000;

export interface SourceText {
  lines: string[];
  /** the end of the file was reached (false: there are more lines than shown) */
  complete: boolean;
}

/** Join chunks into one text from line 1: overlaps are dropped, a gap stops the text there. */
export function mergeChunks(chunks: Chunk[]): string[] {
  const out: string[] = [];
  for (const c of [...chunks].sort((a, b) => a.start - b.start)) {
    const have = out.length;
    if (c.start > have + 1) break;
    const skip = have + 1 - c.start;
    for (let i = Math.max(0, skip); i < c.lines.length; i++) out.push(c.lines[i]);
  }
  return out;
}

/** The request for the next chunk after `have` lines: the window `[have + 1, have + 2 * context + 1]`. */
export function nextChunk(have: number, context = CONTEXT_MAX): { line: number; context: number } {
  return { line: have + 1 + context, context };
}

/** Whether an answer was cut by the server (it holds as many lines as asked for: there may be more). */
export function chunkFull(c: Chunk, asked: number): boolean { return c.lines.length >= asked; }

/** Read the whole file (up to `cap` lines) through `fetch(line | null, context)`. */
export async function loadWhole(fetch: (line: number | null, context: number) => Promise<Chunk>, cap = LINES_CAP): Promise<SourceText> {
  const first = await fetch(null, 0);
  const chunks: Chunk[] = [first];
  let lines = mergeChunks(chunks);
  // the first answer is short of the server's cap: that is the whole file
  if (first.start !== 1 || first.lines.length < FIRST_CAP) return { lines, complete: first.start === 1 };
  while (lines.length < cap) {
    const q = nextChunk(lines.length);
    const c = await fetch(q.line, q.context);
    const before = lines.length;
    chunks.push(c);
    lines = mergeChunks(chunks);
    if (lines.length === before || !chunkFull(c, 2 * q.context + 1)) return { lines: lines.slice(0, cap), complete: lines.length <= cap };
  }
  return { lines: lines.slice(0, cap), complete: false };
}

export interface Hunk { oldStart: number; newStart: number; lines: string[] }

export interface LineMarks {
  /** lines of this version the PR adds (the head side of the diff) */
  added: Set<number>;
  /** lines of this version the PR removes or replaces (the base side) */
  removed: Set<number>;
  /** whether this version is the head (added lines found), the base (removed lines found), or neither matched */
  side: 'head' | 'base' | 'none';
}

/** The lines of one side of a hunk: `+` (new side) or `-` (old side), with their line numbers on that side. */
function sideLines(h: Hunk, side: '+' | '-'): { n: number; text: string }[] {
  const out: { n: number; text: string }[] = [];
  let n = side === '+' ? h.newStart : h.oldStart;
  for (const l of h.lines) {
    const c = l[0];
    if (c === '\\') continue;
    if (c === side) { out.push({ n, text: l.slice(1) }); n++; }
    else if (c === ' ' || c === undefined) n++;
    // the other side's lines do not move this side's numbers
  }
  return out;
}

/**
 * Find the lines of a hunk side in this text: at their own numbers, or shifted by the same offset (the file moved on
 * since the PR: lines were added or removed above the hunk). Returns the matched line numbers of this text.
 */
function matchSide(text: string[], want: { n: number; text: string }[], maxShift: number): number[] {
  if (!want.length) return [];
  const hits = (d: number) => want.filter((w) => text[w.n - 1 + d] !== undefined && text[w.n - 1 + d] === w.text).length;
  let best = 0, bestHits = hits(0);
  if (bestHits < want.length) {
    for (let k = 1; k <= maxShift && bestHits < want.length; k++) {
      for (const d of [k, -k]) { const x = hits(d); if (x > bestHits) { best = d; bestHits = x; } }
    }
  }
  const got = want.filter((w) => text[w.n - 1 + best] === w.text);
  // blank lines alone are no evidence
  if (!got.some((w) => w.text.trim())) return [];
  return got.map((w) => w.n + best);
}

/**
 * Mark the changed lines of a PR on this version of the file. The map shows the town at its scanned ref: when the PR
 * is merged there the added lines are found (head side), when it is not the removed ones are (base side). Only lines
 * whose text agrees are marked; blank lines never decide the side.
 */
export function markChanges(text: string[], hunks: Hunk[], maxShift = 200): LineMarks {
  const added = new Set<number>(), removed = new Set<number>();
  let addScore = 0, delScore = 0;
  for (const h of hunks) {
    const plus = sideLines(h, '+'), minus = sideLines(h, '-');
    const a = matchSide(text, plus, maxShift), d = matchSide(text, minus, maxShift);
    a.forEach((n) => added.add(n));
    d.forEach((n) => removed.add(n));
    addScore += a.filter((n) => text[n - 1]?.trim()).length;
    delScore += d.filter((n) => text[n - 1]?.trim()).length;
  }
  // one version is either the head or the base: keep the side that matched better
  if (addScore === 0 && delScore === 0) return { added: new Set(), removed: new Set(), side: 'none' };
  if (addScore >= delScore) return { added, removed: new Set(), side: 'head' };
  return { added: new Set(), removed, side: 'base' };
}

/** The line range a function covers for the highlight: from its line, `nloc` lines, never into the next function. */
export function functionRange(fns: { line: number; nloc: number }[], i: number, total: number): [number, number] {
  const f = fns[i];
  const next = fns.filter((g) => g.line > f.line).reduce((m, g) => Math.min(m, g.line), Infinity);
  // nloc leaves out blank and comment lines: allow a little more, but never into the next function
  const end = Math.min(total, next - 1, f.line + Math.ceil(Math.max(1, f.nloc) * 1.3) - 1);
  return [f.line, Math.max(f.line, end)];
}
