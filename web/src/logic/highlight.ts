// Syntax colours for the code panels, without a dependency: one pass of a language's regular expression over the whole
// text (so strings and comments of many lines are right), then one piece of safe HTML per line. Not a parser: words are
// told apart by a keyword list, a capital first letter (types) and a following "(" (calls). Pure.

export type Lang = 'py' | 'js' | 'java' | 'css' | 'html' | 'json' | 'yaml' | 'sh' | 'sql' | 'md' | 'plain';

const BY_EXT: Record<string, Lang> = {
  py: 'py', pyi: 'py', ts: 'js', tsx: 'js', js: 'js', jsx: 'js', mjs: 'js', cjs: 'js', mts: 'js', java: 'java', kt: 'java', kts: 'java', cs: 'java', go: 'java', rs: 'java',
  c: 'java', h: 'java', cpp: 'java', swift: 'java', scala: 'java', css: 'css', scss: 'css', less: 'css', html: 'html', htm: 'html', xml: 'html', svg: 'html', vue: 'html', svelte: 'html',
  json: 'json', jsonc: 'json', yml: 'yaml', yaml: 'yaml', toml: 'yaml', ini: 'yaml', env: 'yaml', sh: 'sh', bash: 'sh', zsh: 'sh', sql: 'sql', md: 'md', mdx: 'md',
};
export function langOf(path: string): Lang {
  const name = path.split('/').pop()!.toLowerCase();
  if (/^dockerfile|^makefile$/.test(name)) return 'sh';
  return BY_EXT[name.includes('.') ? name.split('.').pop()! : ''] ?? 'plain';
}

const words = (s: string): ReadonlySet<string> => new Set(s.split(' '));
const KEYWORDS: Partial<Record<Lang, ReadonlySet<string>>> = {
  py: words('and as assert async await break case class continue def del elif else except finally for from global if import in is lambda match nonlocal not or pass raise return try while with yield'),
  js: words('abstract as asserts async await break case catch class const continue declare default delete do else enum export extends finally for from function get if implements import in infer instanceof interface is keyof let namespace new of private protected public readonly return satisfies set static super switch throw try type typeof var void while with yield'),
  java: words('abstract async await base break case catch class const continue data def default defer do else enum export extends extern final finally fn for foreach func fun go if impl implements import in instanceof interface internal is let long int short byte char float double boolean bool void match mod mut namespace native new object open operator out override package private protected pub public readonly record ref return sealed static struct super suspend switch synchronized throw throws trait try type use using val var virtual volatile when where while yield'),
  sh: words('if then else elif fi for in do done while until case esac function return export local set unset exit source FROM RUN COPY ADD CMD ENTRYPOINT ENV ARG WORKDIR EXPOSE USER VOLUME AS'),
  sql: words('add all alter and as asc begin between by case check column commit constraint create cross default delete desc distinct drop else end exists foreign from full group having if in index inner insert into is join key left like limit not null offset on or order outer primary references replace returning right rollback select set table then union unique update using values view when where with'),
};
const CONSTS: ReadonlySet<string> = words('True False None true false null undefined NaN Infinity self cls this nil yes no on off');

const NUM = String.raw`(?<n>\b(?:0[xXbBoO][\da-fA-F_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?)[a-zA-Z%]*)`;
const WORD = String.raw`(?<w>[\p{L}_$][\p{L}\p{N}_$]*)`;
/** a backtick, spelled out so that it does not end the raw strings below */
const BT = '\x60';
const DQ = String.raw`"(?:\\[^\n]|[^"\\\n])*"?`, SQ = String.raw`'(?:\\[^\n]|[^'\\\n])*'?`;
const re = (...parts: string[]): RegExp => new RegExp(parts.join('|'), 'gu');
const RULES: Record<Exclude<Lang, 'plain'>, () => RegExp> = {
  py: () => re(String.raw`(?<c>#[^\n]*)`, String.raw`(?<s>\b[rRbBfFuU]{0,2}(?:"""[\s\S]*?(?:"""|$(?![\s\S]))|'''[\s\S]*?(?:'''|$(?![\s\S])))|(?:"""[\s\S]*?(?:"""|$(?![\s\S]))|'''[\s\S]*?(?:'''|$(?![\s\S])))|\b[rRbBfFuU]{1,2}(?:${DQ}|${SQ})|${DQ}|${SQ})`, String.raw`(?<d>@[\w.]+)`, NUM, WORD),
  // a "/" after an operator opens a regular expression, elsewhere it divides
  js: () => re(String.raw`(?<c>\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$(?![\s\S])))`, String.raw`(?<s>${BT}(?:\\[\s\S]|[^${BT}\\])*${BT}?|${DQ}|${SQ}|(?<=(?:[(,=:!&|?{;[]|=>|\breturn)[ \t]*)\/(?![*\/])(?:\\[^\n]|\[(?:\\[^\n]|[^\]\\\n])*\]|[^\/\\\n[])+\/[a-z]*)`, String.raw`(?<d>@[\w.]+)`, NUM, WORD),
  java: () => re(String.raw`(?<c>\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$(?![\s\S])))`, String.raw`(?<s>"""[\s\S]*?(?:"""|$(?![\s\S]))|${DQ}|'(?:\\[^\n]|[^'\\\n]){1,6}')`, String.raw`(?<d>@[\w.]+)`, NUM, WORD),
  css: () => re(String.raw`(?<c>\/\*[\s\S]*?(?:\*\/|$(?![\s\S])))`, `(?<s>${DQ}|${SQ})`, String.raw`(?<k>@[\w-]+|!important)`, String.raw`(?<n>#[\da-fA-F]{3,8}\b|-?\d*\.?\d+(?:[a-z]+\b|%)?)`, String.raw`(?<a>--[\w-]+|[a-z-]+(?=\s*:[^:]))`, String.raw`(?<t>[.#][\w-]+)`),
  html: () => re(String.raw`(?<c><!--[\s\S]*?(?:-->|$(?![\s\S])))`, String.raw`(?<k><\/?[\w:-]+|\/?>)`, String.raw`(?<a>[\w:@.-]+(?==["'{]))`, `(?<s>${DQ})`, String.raw`(?<n>&[\w#]+;)`),
  json: () => re(String.raw`(?<c>\/\/[^\n]*)`, String.raw`(?<a>"(?:\\[^\n]|[^"\\\n])*"(?=\s*:))`, `(?<s>${DQ})`, NUM, WORD),
  yaml: () => re(String.raw`(?<c>(?<=^|\s)#[^\n]*)`, String.raw`(?<k>^\s*\[\[?[^\]\n]+\]\]?(?=\s*$))`, String.raw`(?<a>(?<=^[ \t]*(?:- +)?)[\w./$-]+(?=\s*[:=](?:\s|$)))`, `(?<s>${DQ}|${SQ})`, NUM, WORD),
  sh: () => re(String.raw`(?<c>(?<=^|\s)#[^\n]*)`, String.raw`(?<s>"(?:\\[\s\S]|[^"\\])*"?|'[^']*'?)`, String.raw`(?<a>\$\{?[\w@#?*!-]+\}?)`, NUM, WORD),
  sql: () => re(String.raw`(?<c>--[^\n]*|\/\*[\s\S]*?(?:\*\/|$(?![\s\S])))`, String.raw`(?<s>'(?:''|[^'])*'?)`, NUM, WORD),
  md: () => re(String.raw`(?<k>^#{1,6} [^\n]*)`, String.raw`(?<s>^${BT}{3}[\s\S]*?(?:^${BT}{3}|$(?![\s\S]))|${BT}[^${BT}\n]+${BT})`, String.raw`(?<t>\*\*[^*\n]+\*\*)`, String.raw`(?<a>\[[^\]\n]*\]\([^)\n]*\))`, String.raw`(?<c>^>[^\n]*)`),
};

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ESC[c]);

/** Class of a word: k keyword, l constant, t type, f call, '' plain. */
function wordClass(lang: Lang, w: string, text: string, end: number): string {
  const kw = KEYWORDS[lang];
  if (kw?.has(lang === 'sql' ? w.toLowerCase() : w)) {
    // `foo.get(...)`, `{ type: 1 }`: a soft keyword used as a name
    if (lang !== 'sql' && (text[end - w.length - 1] === '.' || (lang === 'js' && /^\s*\??:/.test(text.slice(end, end + 4)) && w !== 'default'))) return text[end] === '(' ? 'f' : '';
    return 'k';
  }
  if (CONSTS.has(w)) return 'l';
  if (lang === 'json' || lang === 'yaml') return '';
  if (/^\p{Lu}/u.test(w) && /\p{Ll}/u.test(w)) return 't';
  return text[end] === '(' ? 'f' : '';
}

/** One piece of escaped HTML per line; every coloured token is a `<span class="hl-x">`. */
export function highlight(lines: readonly string[], lang: Lang): string[] {
  if (lang === 'plain') return lines.map(esc);
  const text = lines.join('\n');
  const rule = new RegExp(RULES[lang]().source, 'gmu');
  let html = '', at = 0;
  for (const m of text.matchAll(rule)) {
    if (!m[0]) continue;
    const i = m.index, end = i + m[0].length, g = m.groups!;
    let cls = '';
    for (const k in g) if (g[k] !== undefined) { cls = k; break; }
    if (cls === 'w') cls = wordClass(lang, m[0], text, end);
    html += esc(text.slice(at, i));
    // a token of many lines opens again on every line
    html += cls ? m[0].split('\n').map((p) => (p ? `<span class="hl-${cls}">${esc(p)}</span>` : '')).join('\n') : esc(m[0]);
    at = end;
  }
  return (html + esc(text.slice(at))).split('\n');
}
