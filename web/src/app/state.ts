// Selection model and URL state.
import { modeOf, setModeParam, type MapMode } from '../logic/mode';
import { viewOf, type TurnView } from '../logic/after';
import { readUcParam, setUcParam } from '../logic/usecases';
// b building, a area (estate), g gate, br bridge (or pier) carrying one or more gates, rs resource (mine, quarry, harbour...), ep endpoint, r route (road through a gate), st street (import roads; `ids`
// holds every road of a bundled street), fl flow between estates, sh data shape, ev turn event, sm smell, grp bubble group,
// dec owner decision (open question), site construction site (open PR, id = prId), tr traffic line (Ruch: data in motion),
// pd a dependency of the open PR's plan (id = its index in `Turn.plan.dependencies`; not kept in the URL), ch a change of
// one file in the open PR (id = its path; the change card).
export type SelType = 'b' | 'a' | 'g' | 'br' | 'rs' | 'ep' | 'r' | 'st' | 'fl' | 'tr' | 'sh' | 'ev' | 'sm' | 'grp' | 'dec' | 'site' | 'pd' | 'ch';
export interface Sel { t: SelType; id: string; ids?: string[] }

const URL_TYPES: SelType[] = ['b', 'a', 'g', 'br', 'rs', 'ep', 'r', 'st', 'fl', 'tr', 'sh', 'ev', 'sm', 'dec', 'site', 'ch'];

export function encodeSel(s: Sel | null): string | null {
  if (!s || s.t === 'grp' || s.t === 'pd') return null;
  return `${s.t}:${s.id}`;
}

export function decodeSel(v: string | null): Sel | null {
  if (!v) return null;
  const i = v.indexOf(':');
  if (i < 1) return null;
  let t = v.slice(0, i) as SelType | 'en' | 'sc';
  // entities and schemas of older links are data shapes now
  if (t === 'en' || t === 'sc') t = 'sh';
  if (!URL_TYPES.includes(t)) return null;
  return { t, id: v.slice(i + 1) };
}

export interface UrlState {
  project: string | null; pr: string | null; sel: Sel | null; fixture: boolean; catalog?: boolean;
  /** building whose prefab view is open */
  inside?: string | null;
  /** plan (default) or traffic */
  mode?: MapMode;
  /** a refactor proposal's "Po" (the town after the PR); only with `pr` */
  view?: TurnView;
  /** the process (use case) drawn on the map */
  uc?: string | null;
}

export function readUrl(search = location.search): UrlState {
  const q = new URLSearchParams(search);
  return {
    project: q.get('project'), pr: q.get('pr'), sel: decodeSel(q.get('sel')), fixture: q.get('fixture') === '1',
    catalog: q.get('catalog') === '1', inside: q.get('inside') || null, mode: modeOf(q),
    view: q.get('pr') ? viewOf(q) : 'przed', uc: readUcParam(search),
  };
}

export function urlQuery(s: UrlState): string {
  const q = new URLSearchParams();
  if (s.fixture) q.set('fixture', '1');
  if (s.catalog) q.set('catalog', '1');
  if (s.project) q.set('project', s.project);
  if (s.pr) q.set('pr', s.pr);
  if (s.pr && s.view === 'po') q.set('view', 'po');
  const sel = encodeSel(s.sel);
  if (sel) q.set('sel', sel);
  if (s.inside) q.set('inside', s.inside);
  setModeParam(q, s.mode ?? 'plan');
  setUcParam(q, s.uc);
  return q.toString();
}

export function writeUrl(s: UrlState): void {
  const qs = urlQuery({ ...s, catalog: s.catalog ?? readUrl().catalog });
  const url = location.pathname + (qs ? '?' + qs : '') + location.hash;
  if (url !== location.pathname + location.search + location.hash) history.replaceState(null, '', url);
}

/**
 * What stays selected when the owner leaves a PR turn ("Zakończ przegląd"): a plain place of the map (a building, an
 * estate, a road...) stays; what belongs to the turn (its change card, an event, a plan dependency, a bubble group)
 * goes, and so does everything of the town after a proposal ("Po": its ids are of the other world).
 */
export function selAfterTurn(sel: Sel | null, wasPo: boolean): Sel | null {
  if (!sel || wasPo) return null;
  return sel.t === 'ch' || sel.t === 'ev' || sel.t === 'pd' || sel.t === 'grp' ? null : sel;
}
