// The bell: what is kept, in what order, and what counts as new.
import { describe, expect, it } from 'vitest';
import { NoticeLog, NOTICES_MAX } from '../src/logic/notices';

describe('notices in the bell', () => {
  it('newest first; the same message is told once and moves up', () => {
    const l = new NoticeLog();
    l.add('a', 1); l.add('b', 2); l.add('a', 3);
    expect(l.items.map((n) => [n.text, n.at])).toEqual([['a', 3], ['b', 2]]);
  });
  it('counts what was not seen; one already shown as a toast does not count', () => {
    const l = new NoticeLog();
    l.add('a', 1); l.add('b', 2, 'error', null, true);
    expect(l.unseen).toBe(1);
    l.seeAll();
    expect(l.unseen).toBe(0);
    expect(l.items).toHaveLength(2);
  });
  it('keeps a bounded list', () => {
    const l = new NoticeLog();
    for (let i = 0; i < NOTICES_MAX + 5; i++) l.add('n' + i, i);
    expect(l.items).toHaveLength(NOTICES_MAX);
    expect(l.items[0].text).toBe('n' + (NOTICES_MAX + 4));
  });
});
