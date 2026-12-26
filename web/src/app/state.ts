// Selection model and URL state.
export type SelType = 'b' | 'g' | 'ep' | 'r' | 'en' | 'sc' | 'ev' | 'sm' | 'grp';
export interface Sel { t: SelType; id: string; ids?: string[] }

export function encodeSel(s: Sel | null): string | null {
  if (!s || s.t === 'grp') return null;
  return `${s.t}:${s.id}`;
}

export function decodeSel(v: string | null): Sel | null {
  if (!v) return null;
  const i = v.indexOf(':');
  if (i < 1) return null;
  const t = v.slice(0, i) as SelType;
  if (!['b', 'g', 'ep', 'r', 'en', 'sc', 'ev', 'sm'].includes(t)) return null;
  return { t, id: v.slice(i + 1) };
}

export interface UrlState { project: string | null; pr: string | null; sel: Sel | null; fixture: boolean; catalog?: boolean }

export function readUrl(search = location.search): UrlState {
  const q = new URLSearchParams(search);
  return { project: q.get('project'), pr: q.get('pr'), sel: decodeSel(q.get('sel')), fixture: q.get('fixture') === '1', catalog: q.get('catalog') === '1' };
}

export function writeUrl(s: UrlState): void {
  const q = new URLSearchParams();
  if (s.fixture) q.set('fixture', '1');
  if (s.catalog ?? readUrl().catalog) q.set('catalog', '1');
  if (s.project) q.set('project', s.project);
  if (s.pr) q.set('pr', s.pr);
  const sel = encodeSel(s.sel);
  if (sel) q.set('sel', sel);
  const qs = q.toString();
  const url = location.pathname + (qs ? '?' + qs : '') + location.hash;
  if (url !== location.pathname + location.search + location.hash) history.replaceState(null, '', url);
}
