import { afterEach, describe, expect, it, vi } from 'vitest';
import { HttpSource } from '../src/data/source';
import { moveErrorText, RESET_OVERLAP, undoErrorText, undoMove, undoStep } from '../src/logic/move';

const area = { id: 'a-1', cityId: 'c', parentId: null, name: 'api', path: 'api', depth: 0, rect: { x: 10, z: 20, w: 30, d: 30 }, buildings: 3, central: false, moved: false };

describe('undo of a move', () => {
  afterEach(() => vi.unstubAllGlobals());

  const mockFetch = () => {
    const calls: { url: string; method: string; body: unknown }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : undefined });
      return new Response(JSON.stringify({ area, previous: { x: 1, z: 2 } }), { status: 200 });
    }));
    return calls;
  };

  it('gives an area that was not moved before back to the planner (DELETE)', async () => {
    const calls = mockFetch();
    await undoMove(new HttpSource('api'), 'ksef', 'a-1', false, { x: 1, z: 2 });
    expect(calls).toEqual([{ url: 'api/projects/ksef/areas/a-1/move', method: 'DELETE', body: undefined }]);
  });

  it('puts an area that was already moved by hand back to its previous coordinates (POST)', async () => {
    const calls = mockFetch();
    await undoMove(new HttpSource('api'), 'ksef', 'a-1', true, { x: 5.5, z: -3 });
    expect(calls).toEqual([{ url: 'api/projects/ksef/areas/a-1/move', method: 'POST', body: { x: 5.5, z: -3 } }]);
  });

  it('falls back to posting the coordinates when the source cannot reset', () => {
    expect(undoStep(false, { x: 1, z: 2 }, { moveArea: async () => null })).toEqual({ kind: 'move', x: 1, z: 2 });
    expect(undoStep(false, { x: 1, z: 2 }, { moveArea: async () => null, resetMove: async () => null })).toEqual({ kind: 'reset' });
  });

  it('resetMove reads the server answer like a move', async () => {
    mockFetch();
    const r = await new HttpSource('api').resetMove('ksef', 'a/1');
    expect(r.previous).toEqual({ x: 1, z: 2 });
    expect((globalThis.fetch as unknown as { mock: { calls: [string][] } }).mock.calls[0][0]).toBe('api/projects/ksef/areas/a%2F1/move');
  });

  it('reports a missing area as not_found', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { code: 'not_found', message: 'x' } }), { status: 404 })));
    await expect(new HttpSource('api').resetMove('ksef', 'zz')).rejects.toMatchObject({ code: 'not_found' });
  });

  it('a reset refused with 409 overlap says so in Polish and changes nothing', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      calls.push(init.method ?? 'GET');
      return new Response(JSON.stringify({ error: { code: 'overlap', message: 'another estate has since been moved onto its planned place; nothing changes' } }), { status: 409 });
    }));
    const err = await undoMove(new HttpSource('api'), 'ksef', 'a-1', false, { x: 1, z: 2 }).then(() => null, (e: unknown) => e);
    expect(err).toMatchObject({ code: 'overlap', status: 409 });
    // only the DELETE went out: no fallback move, the area stays where it is
    expect(calls).toEqual(['DELETE']);
    expect(undoErrorText(err, true)).toBe(RESET_OVERLAP);
    expect(RESET_OVERLAP).toBe('Nie da się przywrócić: na miejscu z planu stoi teraz inne osiedle. Przenieś je najpierw.');
    // a refused move (POST) keeps its own text
    expect(undoErrorText(err, false)).toBe(moveErrorText('overlap'));
    expect(undoErrorText(new Error('x'), true)).toBe(moveErrorText('', 'x'));
  });
});
