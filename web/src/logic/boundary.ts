// Boundaries of estates (docs/contract.md, "Boundaries: which estates are bounded contexts") and how a PR changes
// them ("The town after a pull request"): defaults for older servers and the one-line Polish sentences of the cards.
import type { Boundary, Context } from '../types';
import { count, plural } from './plural';

type Loose = Record<string, unknown>;
const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0);
const pair = (v: unknown) => { const p = (v ?? {}) as Loose; return { imports: n(p.imports), areas: n(p.areas) }; };

/** A boundary from any server; null when absent (an older server: the estate is drawn open, the card says nothing). */
export function normalizeBoundary(v: unknown): Boundary | null {
  if (!v || typeof v !== 'object') return null;
  const b = v as Loose;
  const entrances = Array.isArray(b.entrances) ? (b.entrances as unknown[]).filter((x): x is string => typeof x === 'string') : [];
  return {
    buildings: n(b.buildings), gates: n(b.gates), endpoints: n(b.endpoints), entrances,
    inbound: pair(b.inbound), outbound: pair(b.outbound), internal: n(b.internal), sealed: b.sealed === true,
  };
}

const gates = (k: number) => (k ? count(k, 'brama', 'bramy', 'bram') : 'bez bramy');
const entrances = (k: number) => (k ? count(k, 'wejście', 'wejścia', 'wejść') : 'bez wejścia z zewnątrz');
/** "wychodzi do 4 osiedli" (genitive after "do"); "nie sięga do innych osiedli" for none */
const outTo = (k: number) => (k ? `wychodzi do ${k} ${plural(k, 'osiedla', 'osiedli', 'osiedli')}` : 'nie sięga do innych osiedli');
/** "z zewnątrz sięga się do 7 budynków" */
const reached = (k: number) => `z zewnątrz sięga się do ${k} ${plural(k, 'budynku', 'budynków', 'budynków')}`;

/**
 * The area card's line: a sealed estate "Osiedle za murem: 1 brama, 1 wejście, wychodzi do 4 osiedli"; an open one
 * reached at two or more buildings "Otwarte: z zewnątrz sięga się do 7 budynków"; an open one with several gates
 * "Otwarte: 3 bramy"; nothing for the rest (a small estate, or no boundary from the server).
 */
export function boundarySentence(b: Boundary | null | undefined): string | null {
  if (!b) return null;
  if (b.sealed) return `Osiedle za murem: ${gates(b.gates)}, ${entrances(b.entrances.length)}, ${outTo(b.outbound.areas)}`;
  if (b.entrances.length >= 2) return `Otwarte: ${reached(b.entrances.length)}`;
  if (b.gates >= 2) return `Otwarte: ${gates(b.gates)}`;
  return null;
}

/** The numbers behind the sentence, for "Więcej" (label, value). */
export function boundaryFacts(b: Boundary): [string, string][] {
  return [
    ['Budynki', String(b.buildings)],
    ['Bramy (furtki)', `${b.gates} (${b.endpoints})`],
    ['Wejścia z zewnątrz', String(b.entrances.length)],
    ['Importy do środka', `${b.inbound.imports} z ${count(b.inbound.areas, 'osiedla', 'osiedli', 'osiedli')}`],
    ['Importy na zewnątrz', `${b.outbound.imports} do ${count(b.outbound.areas, 'osiedla', 'osiedli', 'osiedli')}`],
    ['Importy wewnątrz', String(b.internal)],
  ];
}

const buildings = (k: number) => count(k, 'budynek', 'budynki', 'budynków');

/**
 * One line of the PR card's "Granice" per context: "superadmin: nowe osiedle za murem · 1 brama · 1 wejście ·
 * wychodzi do 4 osiedli", "api: 23 → 22 budynki, wejść z zewnątrz 9 → 8", "stare: osiedle znika (było 3 budynki)".
 * A changed estate names only what changed.
 */
export function contextSentence(c: Pick<Context, 'name' | 'path' | 'status' | 'before' | 'after'>): string {
  const name = c.name || c.path;
  const a = c.after, b = c.before;
  if (c.status === 'added' || (!b && a)) {
    if (!a) return `${name}: nowe osiedle`;
    if (a.sealed) return `${name}: nowe osiedle za murem · ${gates(a.gates)} · ${entrances(a.entrances.length)} · ${outTo(a.outbound.areas)}`;
    return `${name}: nowe osiedle, otwarte · ${reached(a.entrances.length)} · ${outTo(a.outbound.areas)}`;
  }
  if (c.status === 'removed' || !a) return `${name}: osiedle znika${b ? ` (było ${buildings(b.buildings)})` : ''}`;
  if (!b) return `${name}: granica się zmienia`;
  const parts: string[] = [];
  if (a.sealed !== b.sealed) parts.push(a.sealed ? 'staje za murem' : 'traci mur');
  if (a.buildings !== b.buildings) parts.push(`${b.buildings} → ${buildings(a.buildings)}`);
  if (a.entrances.length !== b.entrances.length) parts.push(`wejść z zewnątrz ${b.entrances.length} → ${a.entrances.length}`);
  if (a.gates !== b.gates) parts.push(`bram ${b.gates} → ${a.gates}`);
  if (a.outbound.areas !== b.outbound.areas) parts.push(`wychodzi do osiedli ${b.outbound.areas} → ${a.outbound.areas}`);
  if (!parts.length && a.inbound.imports !== b.inbound.imports) parts.push(`importów z zewnątrz ${b.inbound.imports} → ${a.inbound.imports}`);
  return `${name}: ${parts.length ? parts.join(', ') : 'granica się zmienia'}`;
}

/** New estates first, then by the size of the change (the server's order is kept when it already is this one). */
export function contextOrder(list: readonly Context[]): Context[] {
  const size = (c: Context) => {
    if (!c.before || !c.after) return 1000 + (c.after ?? c.before)!.buildings;
    const a = c.after, b = c.before;
    return Math.abs(a.buildings - b.buildings) * 3 + Math.abs(a.entrances.length - b.entrances.length) * 2 + Math.abs(a.gates - b.gates) * 2
      + Math.abs(a.outbound.areas - b.outbound.areas) + (a.sealed !== b.sealed ? 10 : 0);
  };
  const rank = (c: Context) => (c.status === 'added' ? 0 : 1);
  return [...list].sort((p, q) => rank(p) - rank(q) || size(q) - size(p));
}

/** Contexts from any server ([] when absent). */
export function normalizeContexts(v: unknown): Context[] {
  if (!Array.isArray(v)) return [];
  return (v as Loose[]).filter((c) => c && typeof c === 'object').map((c) => ({
    path: typeof c.path === 'string' ? c.path : '', name: typeof c.name === 'string' ? c.name : typeof c.path === 'string' ? c.path : '',
    status: c.status === 'added' || c.status === 'removed' ? c.status : 'changed',
    areaIdBefore: typeof c.areaIdBefore === 'string' && c.areaIdBefore ? c.areaIdBefore : null,
    areaIdAfter: typeof c.areaIdAfter === 'string' && c.areaIdAfter ? c.areaIdAfter : null,
    before: normalizeBoundary(c.before), after: normalizeBoundary(c.after),
  } as Context)).slice(0, 8);
}
