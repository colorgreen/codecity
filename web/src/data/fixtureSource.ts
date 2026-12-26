// Fixture data source: same contract, same turn rules, decisions kept in localStorage.
import type { Action, BuildingDetail, Phase, ProjectSummary, PrSummary, SourceExcerpt, Turn, World } from '../types';
import { ApiError, type DataSource } from './source';
import { buildFixtureWorld } from './fixtureWorld';
import { FIXTURE_PRS, fixtureTurn } from './fixtureTurn';
import { decide, reset, RuleError, setPhase, summarize } from '../logic/turnRules';
import { rng, hashStr } from '../logic/rng';

export interface KV { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void }

const memoryKV = (): KV => {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
};

const VERBS = ['get', 'list', 'create', 'update', 'delete', 'validate', 'build', 'load', 'save', 'map', 'check', 'format', 'parse', 'render'];

export class FixtureSource implements DataSource {
  mode = 'fixture' as const;
  private w: World | null = null;
  private kv: KV;
  /** `world` replaces the invented shop (used by the hidden model catalogue, `?catalog=1`). */
  constructor(kv?: KV, private custom?: { key: string; name: string; world: () => World }) {
    let store = kv;
    if (!store) {
      try { store = globalThis.localStorage; store.getItem('x'); } catch { store = undefined; }
    }
    this.kv = store ?? memoryKV();
  }
  private get worldData(): World { return (this.w ??= this.custom ? this.custom.world() : buildFixtureWorld()); }
  private check(key: string) { if (key !== (this.custom?.key ?? 'kramik')) throw new ApiError('not_found', 'Nie ma takiego projektu.', 404); }

  async projects(): Promise<ProjectSummary[]> {
    if (this.custom) return [{ key: this.custom.key, name: this.custom.name, ref: 'main', sha: 'katalog', hasFriday: false, prCount: 0 }];
    return [{ key: 'kramik', name: 'Kramik (sklep demo)', ref: 'main', sha: 'f1x7ur3a0c0de', hasFriday: true, prCount: FIXTURE_PRS.length }];
  }
  async world(key: string): Promise<World> { this.check(key); return structuredClone(this.worldData); }

  async building(key: string, id: string): Promise<BuildingDetail> {
    this.check(key);
    const w = this.worldData;
    const b = w.buildings.find((x) => x.id === id);
    if (!b) throw new ApiError('not_found', 'Nie ma takiego budynku.', 404);
    const r = rng(hashStr(b.path) ^ 7);
    const gate = w.gates.find((g) => g.buildingId === id);
    const stem = b.name.replace(/\..*$/, '').replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase();
    const functions = gate
      ? gate.endpoints.map((e) => ({ name: e.function, line: e.line, nloc: 8 + Math.round(r() * 20), cc: 1 + Math.round(r() * 5) }))
      : Array.from({ length: b.functions }, (_, i) => ({
        name: `${VERBS[(i + stem.length) % VERBS.length]}_${stem}${i > VERBS.length ? i : ''}`,
        line: 5 + i * Math.max(6, Math.floor(b.nloc / b.functions)),
        nloc: Math.max(3, Math.round((b.nloc / b.functions) * (0.5 + r()))),
        cc: i === 0 ? b.maxCc : 1 + Math.floor(r() * Math.max(1, b.maxCc)),
      }));
    return {
      ...b, functions,
      importsOut: w.roads.filter((x) => x.from === id).map((x) => x.to),
      importsIn: w.roads.filter((x) => x.to === id).map((x) => x.from),
      entities: w.entities.filter((e) => e.buildingId === id).map((e) => e.id),
      schemas: w.schemas.filter((s) => s.buildingId === id).map((s) => s.id),
      endpoints: gate ? gate.endpoints.map((e) => e.id) : [],
    };
  }

  async source(key: string, path: string, line: number, context = 8): Promise<SourceExcerpt> {
    this.check(key);
    const start = Math.max(1, line - context);
    const py = path.endsWith('.py');
    const lines = Array.from({ length: context * 2 + 1 }, (_, i) => {
      const n = start + i;
      if (n === line) return py ? '    total = apply_discount(cart.total, code)  # <- tutaj' : '  const percent = discount / total; // <- tutaj';
      if (n % 9 === 0) return py ? `def step_${n}(cart, code):` : `export function step${n}(cart: Cart) {`;
      if (n % 9 === 8) return '';
      return py ? `    value_${n % 5} = cart.items[${n % 3}].price * qty` : `  const v${n % 5} = cart.items[${n % 3}].price * qty;`;
    });
    return { path, start, lines };
  }

  async prs(key: string, withFindings: boolean): Promise<PrSummary[]> {
    this.check(key);
    return FIXTURE_PRS.filter((p) => !withFindings || p.findings > 0).map((p) => ({ ...p }));
  }

  private load(prId: string): Turn {
    const base = fixtureTurn(prId);
    if (!base) throw new ApiError('not_found', 'Nie ma takiego pull requesta.', 404);
    const raw = this.kv.getItem('codecity:fixture:' + prId);
    if (raw) {
      try {
        const s = JSON.parse(raw) as { decisions: Turn['decisions']; phase: Phase };
        const t = { ...base, decisions: s.decisions ?? {}, phase: s.phase ?? 'build' };
        return { ...t, summary: summarize(t) };
      } catch { /* corrupt entry: start fresh */ }
    }
    return base;
  }
  private save(t: Turn): Turn {
    this.kv.setItem('codecity:fixture:' + t.pr.id, JSON.stringify({ decisions: t.decisions, phase: t.phase }));
    return structuredClone(t);
  }
  private wrap(fn: () => Turn): Turn {
    try { return this.save(fn()); } catch (e) {
      if (e instanceof RuleError) throw new ApiError(e.code, e.message, 409);
      throw e;
    }
  }

  async turn(key: string, prId: string): Promise<Turn> { this.check(key); return structuredClone(this.load(prId)); }
  async decide(key: string, prId: string, eventId: string, action: Action | null): Promise<Turn> {
    this.check(key); return this.wrap(() => decide(this.load(prId), eventId, action));
  }
  async phase(key: string, prId: string, phase: Phase): Promise<Turn> {
    this.check(key); return this.wrap(() => setPhase(this.load(prId), phase));
  }
  async reset(key: string, prId: string): Promise<Turn> { this.check(key); return this.wrap(() => reset(this.load(prId))); }
}
