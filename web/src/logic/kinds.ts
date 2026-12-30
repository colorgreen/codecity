// Building kinds (file roles): Polish names, roles, lens colours, model heights and compatibility with older servers.
// Pure data and functions, no three.js, so it is testable and shared by the scene and the UI.
import { LOOK, LOOKS, vivid } from './look';
import type { Building, BuildingDetail, BuildingKind, Rect, SizeClass } from '../types';

export interface KindInfo {
  /** Polish name of the model shown in the UI */
  name: string;
  /** Polish description of the file role */
  role: string;
  /** colour of the kind in the "Rodzaj" lens and the legend (the muted roof accent of the otherwise grey model) */
  color: number;
}

export const KIND_INFO: Record<BuildingKind, KindInfo> = {
  controller: { name: 'komora celna', role: 'endpointy API, obsługa żądań', color: 0xc88c8f },
  service: { name: 'manufaktura', role: 'logika biznesowa', color: 0xd5a885 },
  repository: { name: 'magazyn', role: 'dostęp do bazy, zapytania', color: 0x8fa8b7 },
  integration: { name: 'latarnia', role: 'klient systemu zewnętrznego', color: 0xe6a491 },
  job: { name: 'młyn', role: 'zadania w tle, harmonogram, CLI', color: 0xbdb0aa },
  security: { name: 'strażnica', role: 'uwierzytelnianie, uprawnienia, kryptografia', color: 0xaca2ce },
  config: { name: 'ratusz', role: 'konfiguracja, stałe, wiązanie zależności', color: 0x95a8c8 },
  entry: { name: 'zamek', role: 'punkt wejścia komponentu', color: 0xdac080 },
  util: { name: 'szopa', role: 'pomocnicze funkcje, formatery', color: 0xb7b1a8 },
  page: { name: 'gospoda', role: 'ekran (strona) frontendu', color: 0xdda588 },
  component: { name: 'kram', role: 'komponent interfejsu', color: 0x8fb4da },
  layout: { name: 'kościół', role: 'powłoka aplikacji, układy, providery', color: 0x9ea2bd },
  hook: { name: 'kuźnia', role: 'hook / composable frontendu', color: 0xa89791 },
  store: { name: 'skarbiec', role: 'stan frontendu (store, konteksty)', color: 0x8fc0b2 },
  client: { name: 'wozownia', role: 'warstwa API frontendu (wołania endpointów)', color: 0xa4bb8b },
  infra: { name: 'studnia', role: 'wdrożenie i utrzymanie', color: 0xa1c3dc },
  other: { name: 'dom', role: 'pozostałe pliki', color: 0xccc4b9 },
};

// the look decides how strong the roofs are (logic/look.ts)
for (const k of Object.values(KIND_INFO)) k.color = vivid(k.color, LOOKS[LOOK].vivid);

/** All kinds in the order of the contract table. */
export const KINDS = Object.keys(KIND_INFO) as BuildingKind[];

/**
 * Mapping of the kinds an older server sends. Data-only kinds (`model`, `schema`, `types`, `granary`) are no longer
 * buildings in the contract; an older server still sends them as files, so they become a plain house.
 */
export const LEGACY_KINDS: Record<string, BuildingKind> = {
  workshop: 'service', gatehouse: 'controller', granary: 'other', stall: 'component',
  tower: 'security', hall: 'entry', house: 'other', model: 'other', schema: 'other', types: 'other',
};

export function isKind(k: unknown): k is BuildingKind {
  return typeof k === 'string' && Object.prototype.hasOwnProperty.call(KIND_INFO, k);
}

/** A contract kind for anything a server sends: legacy kinds are mapped, unknown values become `other`. */
export function normalizeKind(k: unknown): BuildingKind {
  if (isKind(k)) return k;
  if (typeof k === 'string' && Object.prototype.hasOwnProperty.call(LEGACY_KINDS, k)) return LEGACY_KINDS[k];
  return 'other';
}

/** Size class from the footprint width (server footprints are 2.5, 3.5, 4.5, 5.5). */
export function sizeFromWidth(w: number): SizeClass {
  const s = Math.round((Number.isFinite(w) ? w : 2.5) - 1.5);
  return Math.min(4, Math.max(1, s)) as SizeClass;
}

export function normalizeSize(size: unknown, w: number): SizeClass {
  return size === 1 || size === 2 || size === 3 || size === 4 ? size : sizeFromWidth(w);
}

/** Make a building from any server version conform to the current contract (in place). */
export function normalizeBuilding<T extends Building | BuildingDetail>(b: T): T {
  b.kind = normalizeKind(b.kind);
  b.size = normalizeSize(b.size, b.w);
  return b;
}


/**
 * Height of each model as a multiple of its scale (the footprint's shorter side). Ordinary buildings stay at or
 * below 1.6; the landmarks (lighthouse, watchtower, church, windmill, keep) are capped at 2.2. Kept in sync with the
 * geometry by tests/models.test.ts.
 */
export const KIND_TOP: Record<BuildingKind, number> = {
  controller: 0.78, service: 1.3, repository: 0.66, integration: 2.1, job: 1.5,
  security: 1.7, config: 1.5, entry: 1.46, util: 0.5, page: 1.02, component: 0.62, layout: 2.05, hook: 0.86,
  store: 0.9, client: 0.64, infra: 0.66, other: 0.8,
};

export const LANDMARKS: BuildingKind[] = ['integration', 'job', 'security', 'entry', 'layout'];

/** Where the main building's model stands: its `house` (a homestead), else the whole footprint. */
export function houseRect(b: Pick<Building, 'x' | 'z' | 'w' | 'd'> & { house?: Rect | null }): Rect {
  return b.house ?? { x: b.x, z: b.z, w: b.w, d: b.d };
}

/** Uniform scale of a building's model: the shorter side of its house (a homestead's annexes stand beside it). */
export function modelScale(b: Pick<Building, 'w' | 'd'> & { house?: Rect | null }): number {
  const r = b.house ?? b;
  return Math.max(0.5, Math.min(r.w, r.d)) * 0.96;
}

/** Height of the model's highest point above its lot. */
export function modelTop(b: Pick<Building, 'w' | 'd' | 'kind'> & { house?: Rect | null }): number {
  return modelScale(b) * (KIND_TOP[b.kind] ?? KIND_TOP.other);
}

/** Text a search can match a building kind by (Polish name, role and the contract key). */
export function kindSearchText(k: BuildingKind): string {
  const i = KIND_INFO[k] ?? KIND_INFO.other;
  return `${i.name} ${i.role} ${k}`;
}
