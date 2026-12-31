import { describe, expect, it } from 'vitest';
import { highlight, langOf, type Lang } from '../src/logic/highlight';

const strip = (h: string) => h.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
const hl = (lang: Lang, ...l: string[]) => highlight(l, lang);

describe('highlight', () => {
  it('knows the language by the file name', () => {
    expect(['a/b.py', 'x.tsx', 'Dockerfile', 'app.yml', 'LICENSE', 'x.unknown'].map(langOf)).toEqual(['py', 'js', 'sh', 'yaml', 'plain', 'plain']);
  });
  it('colours keywords, strings, comments, calls and types', () => {
    const [l] = hl('py', 'def save(self, x: Item): return "a" # b');
    expect(l).toBe('<span class="hl-k">def</span> <span class="hl-f">save</span>(<span class="hl-l">self</span>, x: <span class="hl-t">Item</span>): <span class="hl-k">return</span> <span class="hl-s">&quot;a&quot;</span> <span class="hl-c"># b</span>');
  });
  it('carries strings and comments over lines', () => {
    expect(hl('py', 'x = """a', 'if b', 'c""" + d')).toEqual(['x = <span class="hl-s">&quot;&quot;&quot;a</span>', '<span class="hl-s">if b</span>', '<span class="hl-s">c&quot;&quot;&quot;</span> + d']);
    expect(hl('js', '/* a', '', 'b */ let x')[2]).toBe('<span class="hl-c">b */</span> <span class="hl-k">let</span> x');
  });
  it('an unclosed quote ends with its line; a regular expression with quotes is one token', () => {
    expect(hl('js', "const a = 'x", 'const b = 1')[1]).toContain('hl-k">const');
    expect(hl('js', 'a.replace(/["`]/g, x)', 'const y = 1')[1]).toContain('hl-k">const');
    expect(hl('js', 'a / b / c')[0]).toBe('a / b / c');
  });
  it('never loses or adds text and never lets HTML through, in any language', () => {
    const src = ['<b onclick="x">&amp;</b>', "a: 'it''s' # c", '```', 'SELECT "x" -- y', '$HOME [[t]]', '', '@d /* q */ `t${1}` 12px #fff'];
    for (const lang of ['py', 'js', 'java', 'css', 'html', 'json', 'yaml', 'sh', 'sql', 'md', 'plain'] as Lang[]) {
      const out = highlight(src, lang);
      expect(out.map(strip), lang).toEqual(src);
      expect(out.join('').replace(/<\/?span[^>]*>/g, ''), lang).not.toMatch(/[<>]/);
    }
  });
});
