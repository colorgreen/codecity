// Use cases ("Procesy"): business processes traced from code (docs/contract.md, "Use cases"). Pure helpers: the shapes,
// a defensive normaliser, grouping and search of the list, the Polish text of a step and the `uc=` URL parameter.
import { plural } from './plural';

export type UseCaseKind = 'screen' | 'action' | 'endpoint' | 'job' | 'worker' | 'cli' | 'webhook';
export type StepKind = 'call' | 'http' | 'read' | 'write' | 'external' | 'enqueue';

export interface UseCaseStep {
  index: number; buildingId: string | null; path: string; function: string; line: number | null; call: string;
  kind: StepKind; cond: 'alt' | 'loop' | null; depth: number;
  routeId: string | null; endpointId: string | null; gateId: string | null; resourceId: string | null;
  shapes: string[];
  /** only in the full use case (`/usecases/{id}`) */
  points: [number, number][]; segments: string[];
}

export type ActorKind = 'person' | 'admin' | 'guest' | 'system' | 'webhook' | 'clock' | 'queue' | 'cli';

/** Who starts the process: a guess from the entry point (docs/contract.md, "Use cases", actor). */
export interface UseCaseActor { kind: ActorKind; label: string; reason: string; guess: boolean }

/** The user's action that starts a front-end process: the event, the element, its label and the handler it runs. */
export interface UseCaseTrigger { event: string; element: string; label: string | null; handler: string; verb: string }

export interface UseCase {
  id: string; name: string; kind: UseCaseKind; actor: UseCaseActor;
  entry: { path: string; line: number | null; label: string; function: string; screens?: string[]; declared?: string; trigger?: UseCaseTrigger };
  steps: UseCaseStep[]; buildings: string[]; areas: string[]; resources: string[];
  crosses: { bridges: string[]; gates: string[] };
  length: number; truncated: boolean; confidence: 'exact' | 'partial';
}

const KINDS: UseCaseKind[] = ['screen', 'action', 'endpoint', 'job', 'worker', 'cli', 'webhook'];
const STEP_KINDS: StepKind[] = ['call', 'http', 'read', 'write', 'external', 'enqueue'];
const ACTOR_KINDS: ActorKind[] = ['person', 'admin', 'guest', 'system', 'webhook', 'clock', 'queue', 'cli'];
/** The actor an older server leaves out: from the kind of the entry point. */
const DEFAULT_ACTOR: Record<UseCaseKind, [ActorKind, string]> = {
  screen: ['person', 'Osoba na froncie'], action: ['person', 'Osoba na froncie'], endpoint: ['system', 'System zewnętrzny'],
  webhook: ['webhook', 'System zewnętrzny'], job: ['clock', 'Zegar (harmonogram)'], worker: ['queue', 'Kolejka'], cli: ['cli', 'Operator (CLI)'],
};
const str = (v: unknown, d = ''): string => (typeof v === 'string' ? v : d);
const strOrNull = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function normalizeStep(s: Record<string, unknown>, i: number): UseCaseStep {
  const pts = Array.isArray(s.points) ? s.points.filter((p): p is [number, number] => Array.isArray(p) && p.length >= 2 && typeof p[0] === 'number' && typeof p[1] === 'number') : [];
  return {
    index: num(s.index) ?? i, buildingId: strOrNull(s.buildingId), path: str(s.path), function: str(s.function), line: num(s.line),
    call: str(s.call), kind: STEP_KINDS.includes(s.kind as StepKind) ? s.kind as StepKind : 'call',
    cond: s.cond === 'alt' || s.cond === 'loop' ? s.cond : null, depth: num(s.depth) ?? 0,
    routeId: strOrNull(s.routeId), endpointId: strOrNull(s.endpointId), gateId: strOrNull(s.gateId), resourceId: strOrNull(s.resourceId),
    shapes: strs(s.shapes), points: pts, segments: strs(s.segments),
  };
}

export function normalizeUseCase(v: unknown): UseCase | null {
  if (!v || typeof v !== 'object') return null;
  const u = v as Record<string, unknown>;
  if (typeof u.id !== 'string' || typeof u.name !== 'string') return null;
  const e = (u.entry ?? {}) as Record<string, unknown>;
  const steps = (Array.isArray(u.steps) ? u.steps : []).filter((s): s is Record<string, unknown> => !!s && typeof s === 'object').map(normalizeStep);
  const cr = (u.crosses ?? {}) as Record<string, unknown>;
  const kind = KINDS.includes(u.kind as UseCaseKind) ? u.kind as UseCaseKind : 'endpoint';
  const a = (u.actor && typeof u.actor === 'object' ? u.actor : {}) as Record<string, unknown>;
  const [dk, dl] = DEFAULT_ACTOR[kind];
  const actor: UseCaseActor = { kind: ACTOR_KINDS.includes(a.kind as ActorKind) ? a.kind as ActorKind : dk, label: str(a.label) || dl,
    reason: str(a.reason), guess: a.guess !== false };
  const t = (e.trigger && typeof e.trigger === 'object' ? e.trigger : null) as Record<string, unknown> | null;
  const trigger: UseCaseTrigger | null = t ? { event: str(t.event), element: str(t.element), label: strOrNull(t.label), handler: str(t.handler), verb: str(t.verb, 'klika') } : null;
  return {
    id: u.id, name: u.name, kind, actor,
    entry: { path: str(e.path), line: num(e.line), label: str(e.label), function: str(e.function),
      ...(Array.isArray(e.screens) ? { screens: strs(e.screens) } : {}), ...(typeof e.declared === 'string' ? { declared: e.declared } : {}),
      ...(trigger ? { trigger } : {}) },
    steps, buildings: strs(u.buildings), areas: strs(u.areas), resources: strs(u.resources),
    crosses: { bridges: strs(cr.bridges), gates: strs(cr.gates) },
    length: num(u.length) ?? steps.length, truncated: u.truncated === true, confidence: u.confidence === 'partial' ? 'partial' : 'exact',
  };
}

export function normalizeUseCases(v: unknown): UseCase[] {
  return (Array.isArray(v) ? v : []).map(normalizeUseCase).filter((u): u is UseCase => !!u);
}

/** The groups of the list, in this order. */
export const GROUPS = [
  { key: 'ui', label: 'Ekrany i akcje', kinds: ['screen', 'action'] },
  { key: 'api', label: 'API', kinds: ['endpoint', 'webhook'] },
  { key: 'bg', label: 'Zadania w tle i harmonogram', kinds: ['job', 'worker'] },
  { key: 'cli', label: 'Polecenia (CLI)', kinds: ['cli'] },
] as const satisfies readonly { key: string; label: string; kinds: readonly UseCaseKind[] }[];
export type GroupKey = (typeof GROUPS)[number]['key'];

export const KIND_LABEL: Record<UseCaseKind, string> = {
  screen: 'ekran', action: 'akcja', endpoint: 'endpoint', webhook: 'webhook', job: 'zadanie', worker: 'wątek w tle', cli: 'polecenie',
};

const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ł/g, 'l');

/** Does the use case match every word of the query (name, entry file and function, screens)? */
export function matchesUseCase(u: UseCase, q: string): boolean {
  const words = fold(q).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = fold([u.name, u.actor.label, u.entry.path, u.entry.function, u.entry.label, ...(u.entry.screens ?? [])].join(' '));
  return words.every((w) => hay.includes(w));
}

export interface UseCaseGroup { key: GroupKey; label: string; items: UseCase[] }

/** Non-empty groups of the matching use cases, each in the server's order (kind, then name). */
export function groupUseCases(list: UseCase[], q = ''): UseCaseGroup[] {
  const hits = list.filter((u) => matchesUseCase(u, q));
  return GROUPS.map((g) => ({ key: g.key, label: g.label, items: hits.filter((u) => (g.kinds as readonly UseCaseKind[]).includes(u.kind)) }))
    .filter((g) => g.items.length);
}

/** One line under a row of the list: stops, estates crossed, resources touched. */
export function useCaseFacts(u: UseCase): string {
  const parts = [`${u.length} ${plural(u.length, 'przystanek', 'przystanki', 'przystanków')}`];
  if (u.areas.length) parts.push(`${u.areas.length} ${plural(u.areas.length, 'osiedle', 'osiedla', 'osiedli')}`);
  if (u.resources.length) parts.push(`${u.resources.length} ${plural(u.resources.length, 'zasób', 'zasoby', 'zasobów')}`);
  return parts.join(' · ');
}

export interface StepNames {
  resource?: (id: string) => string | undefined;
  shape?: (id: string) => string | undefined;
  gate?: (id: string) => string | undefined;
}

/** The icon of an actor on the map and in the card. */
export const ACTOR_ICON: Record<ActorKind, string> = {
  person: 'person', admin: 'admin', guest: 'person', system: 'plug', webhook: 'plug', clock: 'defer', queue: 'queue', cli: 'terminal',
};

/** The actor in one line: "Administrator, zgadnięty: endpoint wymaga api_admin". */
export function actorText(a: UseCaseActor): string {
  return a.label + (a.guess ? `, zgadnięty${a.reason ? ': ' + a.reason : ''}` : a.reason ? `: ${a.reason}` : '');
}

/** What the user does at the start of a front-end process: "klika przycisk „Zapisz” i uruchamia save". */
export function triggerText(t: UseCaseTrigger): string {
  const what = t.label ? `„${t.label}”` : `<${t.element}>`;
  const run = t.handler && t.handler !== 'funkcja w miejscu' ? `, uruchamia ${t.handler}` : '';
  return `${t.verb} ${what}${run}`;
}

/** What a step does, in short Polish ("wywołuje place", "HTTP POST /api/x", "zapisuje Invoice", "wysyła do KSeF"). */
export function stepText(s: UseCaseStep, names: StepNames = {}, u?: UseCase): string {
  if (s.index === 0) {
    const who = u?.actor.label;
    if (u?.entry.trigger) return `${who} ${triggerText(u.entry.trigger)}`;
    if (who && u?.kind === 'screen') return `${who} otwiera ekran`;
    if (who && s.kind === 'http') return `${who} wysyła ${s.call}` + gateText(s, names);
    if (who && u) {
      const det = s.call.replace(/^harmonogram:?\s*/, '').replace(/^(polecenie|start w tle|obsługa wiadomości)\b.*$/, '');
      return `${who} uruchamia ${u.entry.label}${det && det !== u.entry.label ? ` (${det})` : ''}`;
    }
    return s.call || s.function;
  }
  const shapes = s.shapes.map((id) => names.shape?.(id)).filter((x): x is string => !!x);
  const res = s.resourceId ? names.resource?.(s.resourceId) : undefined;
  const what = shapes.length ? shapes.slice(0, 3).join(', ') + (shapes.length > 3 ? ` i ${shapes.length - 3} więcej` : '') : res ?? 'dane';
  switch (s.kind) {
    case 'http': return 'wysyła ' + s.call.replace(/^HTTP\s+/, '') + gateText(s, names) + (s.function ? `, obsługuje ${s.function}` : '');
    case 'read': return shapes.length ? `czyta ${what}${res ? ` (${res})` : ''}` : `czyta dane: ${what}`;
    case 'write': return shapes.length ? `zapisuje ${what}${res ? ` (${res})` : ''}` : `zapisuje dane: ${what}`;
    case 'external': return 'wysyła do ' + (res ?? 'systemu zewnętrznego');
    case 'enqueue': return 'zleca w tle ' + s.function;
    default: return 'wywołuje ' + s.function;
  }
}

function gateText(s: UseCaseStep, names: StepNames): string {
  const g = s.gateId ? names.gate?.(s.gateId) : undefined;
  return g ? ` przez bramę ${g.split(' ')[0]}` : '';
}

/** The marker of a conditional step, or null. */
export function condText(s: UseCaseStep): string | null {
  return s.cond === 'alt' ? 'warunkowo' : s.cond === 'loop' ? 'w pętli' : null;
}

/** Numbers of the stops at each building or resource ("2, 5" when the process comes back to one place). */
export function stopNumbers(u: UseCase): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const s of u.steps) {
    const at = s.kind === 'read' || s.kind === 'write' || s.kind === 'external' ? s.resourceId ?? s.buildingId : s.buildingId;
    if (!at) continue;
    const l = out.get(at) ?? [];
    l.push(s.index + 1);
    out.set(at, l);
  }
  return out;
}

/** How the process uses each resource it reaches: "zapis", "odczyt" or "odczyt i zapis" (null for outside systems). */
export function resourceUse(u: UseCase): Map<string, string | null> {
  const rw = new Map<string, { r: boolean; w: boolean }>();
  for (const s of u.steps) {
    if (!s.resourceId || (s.kind !== 'read' && s.kind !== 'write' && s.kind !== 'external')) continue;
    const e = rw.get(s.resourceId) ?? { r: false, w: false };
    if (s.kind === 'read') e.r = true;
    if (s.kind === 'write') e.w = true;
    rw.set(s.resourceId, e);
  }
  return new Map([...rw].map(([id, e]) => [id, e.r && e.w ? 'odczyt i zapis' : e.w ? 'zapis' : e.r ? 'odczyt' : null]));
}

/** `uc=<id>` in the URL: only ids the server makes (`uc-` and a hash). */
export function readUcParam(search: string): string | null {
  const v = new URLSearchParams(search).get('uc');
  return v && /^uc-[\w-]{1,64}$/.test(v) ? v : null;
}

export function setUcParam(q: URLSearchParams, id: string | null | undefined): void {
  if (id) q.set('uc', id);
  else q.delete('uc');
}
