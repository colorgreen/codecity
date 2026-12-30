// What the map shows by default and what the owner switches on himself (docs/contract.md, "Owner's view: the clean
// map"). By default only the places that need him (an open decision, a PR with a problem) and the work going on now
// (the other open PRs) stand over the map; code quality, dependencies and the agents' observations are layers, off by
// default, remembered in the browser for all projects. Pure: no DOM, no three.js.
import type { Lens } from './lens';
import type { Insights, SiteStatus, Stop, StopKind, TurnEvent } from '../types';
import type { MarkerKind } from './insights';

export type MapLayer = 'quality' | 'deps' | 'agents' | 'foreign';
export type MapLayers = Record<MapLayer, boolean>;

export const LAYERS_KEY = 'codecity:layers';
export const LAYERS_DEFAULT: MapLayers = { quality: false, deps: false, agents: false, foreign: false };

export const LAYER_INFO: Record<MapLayer, { label: string; icon: string; title: string }> = {
  quality: { label: 'Jakość kodu', icon: 'alert', title: 'znaki osiedli i ranking, kolory krytyczności, dymki uwag z bliska' },
  deps: { label: 'Zależności', icon: 'flow', title: 'przewody między osiedlami, pieczęcie i szlabany Twoich reguł' },
  agents: { label: 'Praca agentów', icon: 'agent', title: 'obserwacje pracy agentów, znaki kroniki, odrzucone uwagi recenzji' },
  foreign: { label: 'Cudze', icon: 'person', title: 'PR-y innych osób z numerami i pytania o przejęcie ich gałęzi' },
};
export const LAYER_ORDER: MapLayer[] = ['quality', 'agents', 'deps', 'foreign'];

export function readLayers(store: Pick<Storage, 'getItem'> | null): MapLayers {
  try {
    const v = JSON.parse(store?.getItem(LAYERS_KEY) ?? '{}') as Partial<Record<string, unknown>>, out = { ...LAYERS_DEFAULT };
    for (const k of LAYER_ORDER) if (typeof v?.[k] === 'boolean') out[k] = v[k] as boolean;
    return out;
  } catch { return { ...LAYERS_DEFAULT }; }
}
export function writeLayers(store: Pick<Storage, 'setItem'> | null, v: MapLayers): void {
  try { store?.setItem(LAYERS_KEY, JSON.stringify(v)); } catch { /* private mode */ }
}

// ---- open PRs: a problem the owner must resolve, or work going on

export type SiteFamily = 'problem' | 'work';
const PROBLEM: ReadonlySet<SiteStatus> = new Set<SiteStatus>(['waiting-owner', 'ci-failing', 'conflict']);
/** A PR waiting for the owner, with red CI or a conflict is a problem; the rest (fixing, in review, ready, open) is work in progress. */
export function siteFamily(status: SiteStatus): SiteFamily { return PROBLEM.has(status) ? 'problem' : 'work'; }

/** Attention marker kinds standing on the map: decisions and sites always, estate levels only with "Jakość kodu". */
export function markerShown(kind: MarkerKind, layers: Pick<MapLayers, 'quality'>): boolean {
  return kind === 'decision' || kind === 'site' || kind === 'work' || layers.quality;
}

// ---- somebody else's work

/** The PRs and decisions the map, its lists and its counts show: other people's only with "Cudze". */
export function shownWork(ins: Pick<Insights, 'sites' | 'decisions'>, layers: Pick<MapLayers, 'foreign'>): Pick<Insights, 'sites' | 'decisions'> {
  if (layers.foreign) return ins;
  return { sites: ins.sites.filter((s) => !s.foreign), decisions: ins.decisions.filter((d) => !d.foreign) };
}

// ---- the walk

/** Stop kinds of the walk without "Jakość kodu": the owner's steps in Friday only. */
export const STEP_STOPS: ReadonlySet<StopKind> = new Set<StopKind>(['decision', 'site', 'agent-trouble']);
/** The walk's stops for the layers: all of them with "Jakość kodu", else only decisions and PRs in trouble. */
export function walkStops(stops: Stop[], layers: Pick<MapLayers, 'quality'>): Stop[] {
  return layers.quality ? stops : stops.filter((s) => STEP_STOPS.has(s.kind));
}

// ---- lenses

/**
 * The lens after "Jakość kodu" is switched: on applies "Krytyczność" unless the owner picked another colouring than the
 * neutral one; off returns from "Krytyczność" to the neutral lens (any other lens he picked stays).
 */
export function lensForQuality(on: boolean, lens: Lens): Lens {
  if (on) return lens === 'kind' ? 'critical' : lens;
  return lens === 'critical' ? 'kind' : lens;
}

/** Lens ids offered under "Kolory budynków": "Krytyczność" only with "Jakość kodu", the insight lenses only with insights. */
export function offeredLenses<T extends { id: Lens }>(insightLenses: T[], lenses: T[], hasInsights: boolean, layers: Pick<MapLayers, 'quality'>): T[] {
  const ins = hasInsights ? insightLenses.filter((l) => l.id !== 'critical' || layers.quality) : [];
  return [...ins, ...lenses];
}

// ---- a PR's turn

/**
 * Bubbles of a turn: review findings without a decision are the owner's steps and always stand; the agents'
 * observations and refuted findings only with "Praca agentów", the code smells of the changed buildings only with
 * "Jakość kodu" (either while selected).
 */
export function turnEventShown(e: Pick<TurnEvent, 'id' | 'source' | 'verdict'>, layers: Pick<MapLayers, 'agents' | 'quality'>, selectedId: string | null = null): boolean {
  if (e.id === selectedId) return true;
  if (e.source === 'smell') return layers.quality;
  if (layers.agents) return true;
  return e.source !== 'agent' && e.verdict !== 'refuted';
}

/** The events a review lists (its table, its verdict, keyboard N/P): smells only with "Jakość kodu". */
export function reviewEvents<E extends Pick<TurnEvent, 'source'>>(events: E[], layers: Pick<MapLayers, 'quality'>): E[] {
  return layers.quality ? events : events.filter((e) => e.source !== 'smell');
}
