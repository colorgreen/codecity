// Building kinds (file roles): Polish names, roles, lens colours, model heights and compatibility with older servers.
// Pure data and functions, no three.js, so it is testable and shared by the scene and the UI.
import type { Building, BuildingDetail, BuildingKind, SizeClass, World } from '../types';

export interface KindInfo {
  /** Polish name of the model shown in the UI */
  name: string;
  /** Polish description of the file role */
  role: string;
  /** colour of the kind in the "Rodzaj" lens and the legend (the model's dominant accent) */
  color: number;
}

export const KIND_INFO: Record<BuildingKind, KindInfo> = {
  controller: { name: 'komora celna', role: 'endpointy API, obsługa żądań', color: 0xa8323e },
  service: { name: 'manufaktura', role: 'logika biznesowa', color: 0xc0703a },
  model: { name: 'spichlerz', role: 'encje bazy danych', color: 0xd9b45a },
  schema: { name: 'skład skrzyń', role: 'schematy danych (DTO)', color: 0x8fa85e },
  repository: { name: 'magazyn', role: 'dostęp do bazy, zapytania', color: 0x3f6f8a },
  integration: { name: 'latarnia', role: 'klient systemu zewnętrznego', color: 0xf06b4f },
  job: { name: 'młyn', role: 'zadania w tle, harmonogram, CLI', color: 0xa1887f },
  security: { name: 'strażnica', role: 'uwierzytelnianie, uprawnienia, kryptografia', color: 0x7e6bb5 },
  config: { name: 'ratusz', role: 'konfiguracja, stałe, wiązanie zależności', color: 0x4a6fa5 },
  entry: { name: 'zamek', role: 'punkt wejścia komponentu', color: 0xd4a017 },
  util: { name: 'szopa', role: 'pomocnicze funkcje, formatery', color: 0x8c8172 },
  page: { name: 'gospoda', role: 'ekran (strona) frontendu', color: 0xd2693a },
  component: { name: 'kram', role: 'komponent interfejsu', color: 0x3f86c9 },
  layout: { name: 'kościół', role: 'powłoka aplikacji, układy, providery', color: 0x5e6694 },
  hook: { name: 'kuźnia', role: 'hook / composable frontendu', color: 0x6b5048 },
  store: { name: 'skarbiec', role: 'stan frontendu (store, konteksty)', color: 0x3f9c86 },
  client: { name: 'wozownia', role: 'warstwa API frontendu (wołania endpointów)', color: 0x5f8f32 },
  types: { name: 'biblioteka', role: 'same deklaracje typów', color: 0x7a2e45 },
  infra: { name: 'studnia', role: 'wdrożenie i utrzymanie', color: 0x5f9cc8 },
  other: { name: 'dom', role: 'pozostałe pliki', color: 0xb8a48c },
};

/** All kinds in the order of the contract table. */
export const KINDS = Object.keys(KIND_INFO) as BuildingKind[];

/** Mapping of the kinds an older server sends. */
export const LEGACY_KINDS: Record<string, BuildingKind> = {
  workshop: 'service', gatehouse: 'controller', granary: 'model', stall: 'component',
  tower: 'security', hall: 'entry', house: 'other',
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

export function normalizeWorld(w: World): World {
  for (const b of w.buildings) normalizeBuilding(b);
  return w;
}

/**
 * Height of each model as a multiple of its scale (the footprint's shorter side). Ordinary buildings stay at or
 * below 1.6; the landmarks (lighthouse, watchtower, church, windmill, keep) are capped at 2.2. Kept in sync with the
 * geometry by tests/models.test.ts.
 */
export const KIND_TOP: Record<BuildingKind, number> = {
  controller: 1.22, service: 1.3, model: 1.1, schema: 0.6, repository: 0.66, integration: 2.1, job: 1.5,
  security: 1.7, config: 1.5, entry: 1.78, util: 0.5, page: 1.02, component: 0.62, layout: 2.05, hook: 0.86,
  store: 0.9, client: 0.64, types: 0.82, infra: 0.66, other: 0.8,
};

export const LANDMARKS: BuildingKind[] = ['integration', 'job', 'security', 'entry', 'layout'];

/** Uniform scale of a building's model: the shorter side of its footprint. */
export function modelScale(b: Pick<Building, 'w' | 'd'>): number {
  return Math.max(0.5, Math.min(b.w, b.d)) * 0.96;
}

/** Height of the model's highest point above its lot. */
export function modelTop(b: Pick<Building, 'w' | 'd' | 'kind'>): number {
  return modelScale(b) * (KIND_TOP[b.kind] ?? KIND_TOP.other);
}

/** Text a search can match a building kind by (Polish name, role and the contract key). */
export function kindSearchText(k: BuildingKind): string {
  const i = KIND_INFO[k] ?? KIND_INFO.other;
  return `${i.name} ${i.role} ${k}`;
}
