import { describe, expect, it } from 'vitest';
import { decodeSel, encodeSel, readUrl, urlQuery } from '../src/app/state';

describe('URL state', () => {
  it('round-trips the selection and the prefab view', () => {
    const s = readUrl('?fixture=1&sel=b:web/src/a.ts&inside=b-9');
    expect(s.sel).toEqual({ t: 'b', id: 'web/src/a.ts' });
    expect(s.inside).toBe('b-9');
    expect(s.fixture).toBe(true);
    const q = urlQuery(s);
    expect(readUrl('?' + q)).toEqual(s);
    expect(urlQuery({ ...s, inside: null })).not.toContain('inside');
  });
  it('decodes new selection kinds and maps old entity/schema links to shapes', () => {
    for (const t of ['a', 'st', 'sh'] as const) expect(decodeSel(`${t}:x`)).toEqual({ t, id: 'x' });
    expect(decodeSel('en:e-Order')).toEqual({ t: 'sh', id: 'e-Order' });
    expect(decodeSel('sc:s-CartOut')).toEqual({ t: 'sh', id: 's-CartOut' });
    expect(decodeSel('zz:1')).toBeNull();
    expect(encodeSel({ t: 'grp', id: 'g' })).toBeNull();
  });
});
