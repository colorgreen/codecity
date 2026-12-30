// A pull request as a change of the plan (`Turn.plan`): new, removed and changed dependencies between estates, contracts
// at the gates and uses of resources, in the same colours as the building changes (green new, red removed, blue
// changed) with the same icons. A flagged new dependency gets a warning and a plain Polish sentence: this is where
// agent mistakes show. Pure, no three.js.
import type { FlowRule, PlanChanges, PlanDependency, PlanEndpoint, PlanFlag, PlanResource, PlanStatus } from '../types';
import { CHANGE_STYLE, type ShownStatus } from './changes';
import type { XZ } from './polyline';

/** Building-change status a plan status is drawn with. */
export const planShown = (s: PlanStatus | 'added' | 'removed'): ShownStatus => (s === 'removed' ? 'deleted' : s === 'added' ? 'added' : 'modified');
export const planColor = (s: PlanStatus): number => CHANGE_STYLE[planShown(s)].color;

export const PLAN_FLAG_TEXT: Record<PlanFlag, string> = {
  mutual: 'importy idą teraz w obie strony',
  cycle: 'zamyka cykl',
  upward: 'kierunek pod prąd warstw',
  'cross-city': 'łączy dwie wyspy',
  forbidden: 'łamie Twoją regułę: zakazane w planie',
};
/** The worst flags first. */
const FLAG_ORDER: PlanFlag[] = ['forbidden', 'cycle', 'mutual', 'upward', 'cross-city'];

/** The flags of a dependency, the worst first. */
export const worstFlags = (flags: PlanFlag[]): PlanFlag[] => FLAG_ORDER.filter((f) => flags.includes(f));

/** A dependency the PR adds (or strengthens) that causes trouble: it must be impossible to miss. */
export const isWarning = (d: PlanDependency): boolean => d.status !== 'removed' && d.flags.length > 0;
/** The strongest warning: the PR breaks a rule the owner set himself. */
export const isForbidden = (d: Pick<PlanDependency, 'status' | 'flags'>): boolean => d.status !== 'removed' && d.flags.includes('forbidden');

/** Does a dependency gain imports with the PR (only those carry flags, see the contract)? */
export const gainsImports = (d: Pick<PlanDependency, 'status' | 'importsBefore' | 'importsAfter'>): boolean =>
  d.status === 'added' || (d.status === 'modified' && d.importsAfter > d.importsBefore);

/**
 * The plan changes under the owner's current rules: a dependency that gains imports in a direction he forbade is
 * flagged `forbidden`, and loses that flag once the rule is gone. The server computes the same when the turn is read,
 * but a decision taken while the turn is open must show at once, without waiting for the turn to be read again.
 * `rules` null (the plan is not known) leaves the server's flags as they are.
 */
export function withRules(p: PlanChanges | null, rules: FlowRule[] | null | undefined): PlanChanges | null {
  if (!p || !rules) return p;
  const forbid = new Set(rules.filter((r) => r.verdict === 'forbid').map((r) => r.fromAreaId + '>' + r.toAreaId));
  let changed = false;
  const dependencies = p.dependencies.map((d) => {
    const want = gainsImports(d) && forbid.has(d.fromAreaId + '>' + d.toAreaId), has = d.flags.includes('forbidden');
    if (want === has) return d;
    changed = true;
    return { ...d, flags: want ? (['forbidden', ...d.flags] as PlanFlag[]) : d.flags.filter((f) => f !== 'forbidden') };
  });
  return changed ? { ...p, dependencies } : p;
}

/** Warnings of a plan in the order they are shown: broken rules first, then by the worst flag. */
export function warningOrder(p: PlanChanges): number[] {
  const rank = (d: PlanDependency) => Math.min(...d.flags.map((f) => FLAG_ORDER.indexOf(f)).filter((x) => x >= 0), 99);
  return p.dependencies.map((d, i) => ({ d, i })).filter(({ d }) => isWarning(d)).sort((a, b) => rank(a.d) - rank(b.d) || a.i - b.i).map(({ i }) => i);
}

/** Warning keys of a plan, worst first: flagged dependencies (`d<i>`, by `warningOrder`), then resource uses that bypass the logic (`r<i>`). */
export function warningKeys(p: PlanChanges): string[] {
  return [...warningOrder(p).map((i) => 'd' + i),
    ...p.resources.map((r, i) => ({ r, i })).filter(({ r }) => r.status === 'added' && r.flags.includes('bypass')).map(({ i }) => 'r' + i)];
}

/** Map pills: desktop shows 3, a phone 2 */
export const WARN_PILLS = 3, WARN_PILLS_SMALL = 2;

/** The warnings that get a pill with text on the map (the worst `max`), and how many more there are (one "+N ostrzeżeń" pill). */
export function warningPills(p: PlanChanges, max: number): { shown: Set<string>; rest: number } {
  const keys = warningKeys(p);
  return { shown: new Set(keys.slice(0, max)), rest: Math.max(0, keys.length - max) };
}

export const moreWarningsText = (n: number): string =>
  `+${n} ${n === 1 ? 'ostrzeżenie' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'ostrzeżenia' : 'ostrzeżeń'}`;

const BY_PR = { added: 'PR dodaje import', removed: 'PR usuwa zależność', modified: 'PR zmienia zależność' };
/** The same without one PR behind it: a difference over many of them. */
export const OVER_TIME: typeof BY_PR = { added: 'Nowy import', removed: 'Usunięta zależność', modified: 'Zmieniona zależność' };

/** "PR dodaje import z services do api: zamyka cykl, kierunek zakazany w planie" */
export function dependencySentence(d: PlanDependency, name: (areaId: string) => string, words = BY_PR): string {
  const from = name(d.fromAreaId), to = name(d.toAreaId);
  const head = d.status === 'added' ? `${words.added} z ${from} do ${to}`
    : d.status === 'removed' ? `${words.removed} ${from} → ${to}`
      : `${words.modified} ${from} → ${to} (importy: ${d.importsBefore} → ${d.importsAfter})`;
  const flags = worstFlags(d.flags).map((f) => PLAN_FLAG_TEXT[f]);
  return flags.length && d.status !== 'removed' ? `${head}: ${flags.join(', ')}` : head;
}

/** Which schema of an endpoint changes ("zmienia się odpowiedź"), or '' when neither. */
export const endpointWhich = (e: Pick<PlanEndpoint, 'request' | 'response'>): string =>
  e.request && e.response ? 'zmienia się zapytanie i odpowiedź' : e.request ? 'zmienia się zapytanie' : e.response ? 'zmienia się odpowiedź' : '';

const ENDPOINT_HEAD: Record<PlanStatus, string> = { added: 'Nowa furtka', removed: 'Usunięta furtka', modified: 'Zmieniona furtka' };

/** "Zmieniona furtka GET /api/cart: zmienia się odpowiedź" */
export function endpointSentence(e: PlanEndpoint): string {
  const which = endpointWhich(e);
  return `${ENDPOINT_HEAD[e.status]} ${e.method} ${e.path}${which && e.status !== 'removed' ? ': ' + which : ''}`;
}

/** "Nowe użycie zasobu Pliki z payments: warstwa API sięga tu bezpośrednio" */
export function resourceSentence(r: PlanResource, area: string): string {
  const head = r.status === 'added' ? `Nowe użycie zasobu ${r.name} z ${area}` : `${area} przestaje używać zasobu ${r.name}`;
  return r.flags.includes('bypass') && r.status === 'added' ? `${head}: warstwa API/UI sięga tu bezpośrednio, z pominięciem logiki` : head;
}

export type PlanState = 'none' | 'unavailable' | 'empty' | 'changes';

/** What the plan block of a turn says: nothing from the server, could not compare, no change, or changes. */
export function planState(p: PlanChanges | null): PlanState {
  if (!p) return 'none';
  if (p.basis === 'unavailable') return 'unavailable';
  return p.dependencies.length + p.endpoints.length + p.resources.length ? 'changes' : 'empty';
}

/** Counts per colour over all plan changes (for the legend). */
export function planCounts(p: PlanChanges | null): Record<'added' | 'removed' | 'modified', number> & { warnings: number } {
  const out = { added: 0, removed: 0, modified: 0, warnings: 0 };
  if (!p || p.basis === 'unavailable') return out;
  for (const d of p.dependencies) { out[d.status]++; if (isWarning(d)) out.warnings++; }
  for (const e of p.endpoints) out[e.status]++;
  for (const r of p.resources) { out[r.status]++; if (r.status === 'added' && r.flags.includes('bypass')) out.warnings++; }
  return out;
}

/** A line of the plan on the map: a dependency or a resource use along its points. */
export interface PlanLine { key: string; status: PlanStatus; warn: boolean; points: XZ[]; segments: string[]; kind: 'dependency' | 'resource'; forbidden?: boolean;
  /** the way on inside the two estates, to the doors of the files behind the change (logic/ghostStreets.ts) */
  tails?: { points: XZ[]; segments: string[] }[] }

export function planLines(p: PlanChanges | null): PlanLine[] {
  if (!p || p.basis === 'unavailable') return [];
  const out: PlanLine[] = [];
  p.dependencies.forEach((d, i) => { if (d.points.length >= 2) out.push({ key: `d${i}`, status: d.status, warn: isWarning(d), forbidden: isForbidden(d), points: d.points, segments: d.segments ?? [], kind: 'dependency' }); });
  p.resources.forEach((r, i) => { if (r.points.length >= 2) out.push({ key: `r${i}`, status: r.status, warn: r.status === 'added' && r.flags.includes('bypass'), points: r.points, segments: r.segments ?? [], kind: 'resource' }); });
  return out;
}

/**
 * The plan as the map draws it: none at all where it does not belong (a refactor's plan is told in terms of the town
 * after, so it is drawn only on "Po"), and without the lines whose estate the drawn world does not know (an id of the
 * other world: the line is skipped, its text stays in the card). Indices are kept (`d3` stays the fourth dependency).
 */
export function mapPlan(p: PlanChanges | null, show: boolean, hasArea: (id: string) => boolean): PlanChanges | null {
  if (!p || !show) return null;
  return {
    ...p,
    dependencies: p.dependencies.map((d) => (hasArea(d.fromAreaId) && hasArea(d.toAreaId) ? d : { ...d, points: [], segments: [] })),
    resources: p.resources.map((r) => (hasArea(r.areaId) ? r : { ...r, points: [], segments: [] })),
  };
}

/** Ground box around lines of the plan (by default only the warnings: those the whole-PR view must frame). */
export function planBox(lines: PlanLine[], onlyWarnings = true): [number, number, number, number] | null {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const l of lines) {
    if (onlyWarnings && !l.warn) continue;
    for (const [x, z] of l.points) { x0 = Math.min(x0, x); z0 = Math.min(z0, z); x1 = Math.max(x1, x); z1 = Math.max(z1, z); }
  }
  return x0 <= x1 ? [x0, z0, x1, z1] : null;
}

/** Union of two ground boxes (either may be missing). */
export function unionBox(a: [number, number, number, number] | null, b: [number, number, number, number] | null): [number, number, number, number] | null {
  if (!a) return b;
  if (!b) return a;
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
}
