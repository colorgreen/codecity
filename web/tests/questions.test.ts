// "Zapytaj o ten element": what a question is about, its request and the answer's markdown.
import { describe, expect, it } from 'vitest';
import { blocks, codeRef, questionBody, questionTarget } from '../src/logic/questions';

const building = { path: 'app/a.py', area: null, city: null };
const pr = { id: '7', number: 7, title: 'T' };

describe('what a question is about', () => {
  it('a file, a class in it, an estate, a dependency', () => {
    expect(questionTarget({ building })).toMatchObject({ path: 'app/a.py', line: null, title: 'a.py', prId: null });
    expect(questionTarget({ building, symbol: { name: 'A', line: 9 } })).toMatchObject({ line: 9, label: 'A', title: 'A · a.py' });
    expect(questionTarget({ area: { path: 'app/x', city: null, buildings: 3 } })).toMatchObject({ path: 'app/x', label: 'katalog' });
    expect(questionTarget({}, { from: 'app/a.py', to: 'lib/b.py', count: 2 })).toMatchObject({ path: 'app/a.py', title: 'a.py → b.py', label: 'zależność app/a.py → lib/b.py (2 importów)' });
  });
  it('an open PR carries the question; without a selection it is about the PR; nothing at all is no question', () => {
    expect(questionTarget({ building, pr })).toMatchObject({ path: 'app/a.py', prId: '7' });
    expect(questionTarget({ pr })).toMatchObject({ path: null, title: 'PR #7' });
    expect(questionTarget({ pr: { ...pr, number: null } })).toBeNull();
    expect(questionTarget({})).toBeNull();
  });
  it('a thread goes on by its id, a PR conversation names the place again', () => {
    expect(questionBody(questionTarget({ building })!, ' Czemu? ', 4)).toEqual({ question: 'Czemu?', path: 'app/a.py', thread: 4 });
    expect(questionBody(questionTarget({ building, pr })!, 'Czemu?', 4)).toEqual({ question: 'Czemu?', path: 'app/a.py', prId: '7' });
  });
});

describe('the answer', () => {
  it('splits into paragraphs, lists and code', () => {
    expect(blocks('Bo **tak**,\n`a.py:3`.\n\n- raz\n2. dwa\n```python\nx = 1\n```').map((b) => b.t)).toEqual(['p', 'li', 'li', 'code']);
    expect(blocks('Bo **tak**, `a.py:3`.')[0]).toEqual({ t: 'p', parts: [{ t: 'text', v: 'Bo ' }, { t: 'bold', v: 'tak' }, { t: 'text', v: ', ' }, { t: 'code', v: 'a.py:3' }, { t: 'text', v: '.' }] });
  });
  it('knows a file and its line in a code span', () => {
    expect(codeRef('app/a.py:12-20')).toEqual({ path: 'app/a.py', line: 12 });
    expect(codeRef('place()')).toBeNull();
  });
});
