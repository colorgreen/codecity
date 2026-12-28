import { describe, expect, it } from 'vitest';
import { functionRange, loadWhole, markChanges, mergeChunks, nextChunk, type Chunk } from '../src/logic/sourceFile';

/** The server's /source: without a line the first 3000 lines, with a line a window of line ± context (context ≤ 1000). */
function server(total: number) {
  const file = Array.from({ length: total }, (_, i) => `line ${i + 1}`);
  const calls: (number | null)[] = [];
  const fetch = async (line: number | null, context: number): Promise<Chunk> => {
    calls.push(line);
    const c = Math.max(0, Math.min(context, 1000));
    const start = line === null ? 1 : Math.max(1, line - c);
    const end = line === null ? Math.min(total, 3000) : Math.min(total, line + c);
    return { start, lines: file.slice(start - 1, end) };
  };
  return { file, calls, fetch };
}

describe('the whole source of a file, in chunks', () => {
  it('a short file is one answer', async () => {
    const s = server(120);
    const r = await loadWhole(s.fetch);
    expect(r.complete).toBe(true);
    expect(r.lines).toEqual(s.file);
    expect(s.calls).toEqual([null]);
  });
  it('a long file is read window after window until an answer comes back short', async () => {
    const s = server(7500);
    const r = await loadWhole(s.fetch);
    expect(r.complete).toBe(true);
    expect(r.lines).toEqual(s.file);
    expect(s.calls).toEqual([null, 4001, 6002, 8003]);
  });
  it('a file of exactly the first cap ends with an empty window', async () => {
    const s = server(3000);
    const r = await loadWhole(s.fetch);
    expect(r).toEqual({ lines: s.file, complete: true });
  });
  it('stops at the cap and says the file is longer', async () => {
    const s = server(9000);
    const r = await loadWhole(s.fetch, 5000);
    expect(r.complete).toBe(false);
    expect(r.lines).toHaveLength(5000);
    expect(r.lines[4999]).toBe('line 5000');
  });
  it('joins overlapping chunks and stops at a gap', () => {
    expect(mergeChunks([{ start: 3, lines: ['c', 'd', 'e'] }, { start: 1, lines: ['a', 'b', 'c'] }])).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(mergeChunks([{ start: 1, lines: ['a'] }, { start: 5, lines: ['e'] }])).toEqual(['a']);
    expect(nextChunk(3000)).toEqual({ line: 4001, context: 1000 });
  });
});

describe('changed lines of a PR on this version of the file', () => {
  const hunk = { oldStart: 2, newStart: 2, lines: [' b', '-c old', '+c new', '+c more', ' d'] };
  it('marks the added lines when this version is the head', () => {
    const head = ['a', 'b', 'c new', 'c more', 'd'];
    const m = markChanges(head, [hunk]);
    expect(m.side).toBe('head');
    expect([...m.added]).toEqual([3, 4]);
    expect(m.removed.size).toBe(0);
  });
  it('marks the removed lines when this version is from before the PR', () => {
    const base = ['a', 'b', 'c old', 'd'];
    const m = markChanges(base, [hunk]);
    expect(m.side).toBe('base');
    expect([...m.removed]).toEqual([3]);
  });
  it('finds a hunk that moved (lines added above it since), and marks nothing that does not agree', () => {
    const shifted = ['x', 'y', 'a', 'b', 'c new', 'c more', 'd'];
    expect([...markChanges(shifted, [hunk]).added]).toEqual([5, 6]);
    expect(markChanges(['zzz', 'q'], [hunk]).side).toBe('none');
    // blank lines alone are no evidence
    expect(markChanges(['', '', ''], [{ oldStart: 1, newStart: 1, lines: ['+'] }]).side).toBe('none');
  });
  it('a function covers its lines but never runs into the next one', () => {
    const fns = [{ line: 1, nloc: 10 }, { line: 5, nloc: 3 }, { line: 20, nloc: 100 }];
    expect(functionRange(fns, 0, 50)).toEqual([1, 4]);
    expect(functionRange(fns, 1, 50)).toEqual([5, 8]);
    expect(functionRange(fns, 2, 50)).toEqual([20, 50]);
  });
});
