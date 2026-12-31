// Fixture data source: same contract, same turn rules, decisions kept in localStorage.
import type { Action, Building, BuildingDetail, ChangeDetail, Chronicle, FlowRule, Plan, PrSort, ExportInfo, FunctionInfo, Insights, IssueDraft, MoveResult, Phase, PropInfo, ProjectSummary, PrSummary, SourceExcerpt, Street, StreetQuery, Turn, World } from '../types';
import { PROPS } from './fixtureCatalog';
import { ApiError, type DataSource, type PreviewFrame } from './source';
import { REFACTOR_PR, refactorContexts, refactorPlan, refactorSteps, refactorWorld } from './fixtureRefactor';
import { fixturePreviewPage } from './fixtureHomesteads';
import { buildFixtureWorld } from './fixtureWorld';
import { FixtureSplit } from './fixtureSplit';
import { normalizeSplitList, normalizeSplitPlan } from '../logic/split';
import type { SplitOrder } from './source';
import { Graph } from './fixtureNetwork';
import { fixtureOrders } from './fixtureOrders';
import type { OrderList } from '../logic/orders';
import { fixtureStreets } from './fixtureStreets';
import { FIXTURE_PRS, fixtureTurn } from './fixtureTurn';
import { decide, reset, RuleError, setPhase, summarize } from '../logic/turnRules';
import { rng, hashStr } from '../logic/rng';
import { moveCheck } from '../logic/move';
import { buildFixtureInsights, fixtureDraft } from './fixtureInsights';
import { fixtureChangeDetail } from './fixtureChange';
import { fixtureChronicle, fixturePlan, type StopRating } from './fixtureOwner';

/** The fixture's clock: its framework data is invented around this moment. */
const NOW = new Date('2026-12-27T09:00:00Z');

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
  private get worldData(): World { return (this.w ??= this.custom ? this.custom.world() : buildFixtureWorld({ moves: this.moves })); }
  private get moves(): Record<string, { x: number; z: number }> { return this.readKV<Record<string, { x: number; z: number }>>('codecity:fixture:moves', {}); }

  /** The move endpoint, emulated: the same distance rules as the client's check, then the island is laid out again. */
  async moveArea(key: string, areaId: string, x: number, z: number): Promise<MoveResult> {
    this.check(key);
    if (this.custom) throw new ApiError('bad_request', 'Tego widoku nie da się przestawiać.', 400);
    const w = this.worldData, a = w.areas.find((v) => v.id === areaId);
    if (!a) throw new ApiError('not_found', 'Nie ma takiego osiedla.', 404);
    if (!Number.isFinite(x) || !Number.isFinite(z)) throw new ApiError('bad_request', 'Złe współrzędne.', 400);
    const check = moveCheck(w, areaId, x, z);
    if (!check.ok) throw new ApiError(check.code, check.reason, 409);
    const before = this.moves, previous = { x: a.rect.x, z: a.rect.z };
    this.kv.setItem('codecity:fixture:moves', JSON.stringify({ ...before, [areaId]: { x, z } }));
    this.w = null; this.after = null; this.graph = null; this.ins = null;
    try {
      const moved = this.worldData.areas.find((v) => v.id === areaId)!;
      return { area: structuredClone(moved), previous };
    } catch (e) {
      // the island could not be planned around this spot: put everything back
      this.kv.setItem('codecity:fixture:moves', JSON.stringify(before));
      this.w = null;
      throw new ApiError('outside', 'Tu nie da się poprowadzić dróg: ' + (e as Error).message, 409);
    }
  }
  /** The reset endpoint, emulated: the manual position is forgotten and the island is laid out again. */
  async resetMove(key: string, areaId: string): Promise<MoveResult> {
    this.check(key);
    if (this.custom) throw new ApiError('bad_request', 'Tego widoku nie da się przestawiać.', 400);
    const a = this.worldData.areas.find((v) => v.id === areaId);
    if (!a) throw new ApiError('not_found', 'Nie ma takiego osiedla.', 404);
    const previous = { x: a.rect.x, z: a.rect.z };
    const { [areaId]: _gone, ...rest } = this.moves;
    this.kv.setItem('codecity:fixture:moves', JSON.stringify(rest));
    this.w = null; this.after = null; this.graph = null; this.ins = null;
    return { area: structuredClone(this.worldData.areas.find((v) => v.id === areaId)!), previous };
  }
  private check(key: string) { if (key !== (this.custom?.key ?? 'kramik')) throw new ApiError('not_found', 'Nie ma takiego projektu.', 404); }

  async projects(): Promise<ProjectSummary[]> {
    if (this.custom) return [{ key: this.custom.key, name: this.custom.name, ref: 'main', sha: 'katalog', hasFriday: false, prCount: 0 }];
    return [{ key: 'kramik', name: 'Kramik (sklep demo)', ref: 'main', sha: 'f1x7ur3a0c0de', hasFriday: true, prCount: FIXTURE_PRS.length }];
  }
  async world(key: string): Promise<World> { this.check(key); return structuredClone(this.worldData); }

  private seen = new Map<string, string>();
  async orders(key: string): Promise<OrderList> {
    this.check(key);
    const list = fixtureOrders(this.custom ? [] : this.worldData.buildings, this.worldData.areas);
    for (const o of list.items) if (this.seen.get(o.id) === o.state) o.unseen = false;
    return list;
  }
  async seenOrders(_key: string, items: { id: string; state: string }[]): Promise<void> { for (const i of items) this.seen.set(i.id, i.state); }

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
      ...structuredClone(b), functions,
      importsOut: w.roads.filter((x) => x.from === id).map((x) => x.to),
      importsIn: w.roads.filter((x) => x.to === id).map((x) => x.from),
      exports: exportsOf(b, functions), props: propsOf(b, functions),
      shapes: w.shapes.filter((s) => s.users.includes(id) || s.file === b.path).map((s) => s.id),
      endpoints: gate ? gate.endpoints.map((e) => e.id) : [],
    };
  }

  private graph: Graph | null = null;
  /** Streets computed locally from the fixture network, like the server would. */
  async streets(key: string, q: StreetQuery): Promise<Street[]> {
    this.check(key);
    const w = this.worldData;
    this.graph ??= new Graph(w.network);
    return structuredClone(fixtureStreets(w, this.graph, q, 'prId' in q ? new Set(this.load(q.prId).steps.flatMap((s) => s.changes.map((c) => c.buildingId ?? ''))) : undefined));
  }

  async source(key: string, path: string, line: number | null, context = 8): Promise<SourceExcerpt> {
    this.check(key);
    const py = path.endsWith('.py');
    // the invented file is as long as its building says (a little more for blank lines and comments)
    const b = this.worldData.buildings.find((x) => x.path === path);
    const total = Math.max(24, Math.round((b?.nloc ?? 120) * 1.15));
    const start = line === null ? 1 : Math.max(1, line - context);
    const end = line === null ? Math.min(total, 3000) : line + context;
    const lines = Array.from({ length: Math.max(0, end - start + 1) }, (_, i) => {
      const n = start + i;
      if (n === line) return py ? '    total = apply_discount(cart.total, code)  # <- tutaj' : '  const percent = discount / total; // <- tutaj';
      if (n % 9 === 0) return py ? `def step_${n}(cart, code):` : `export function step${n}(cart: Cart) {`;
      if (n % 9 === 8) return '';
      return py ? `    value_${n % 5} = cart.items[${n % 3}].price * qty` : `  const v${n % 5} = cart.items[${n % 3}].price * qty;`;
    });
    return { path, start, lines };
  }

  async prs(key: string, withFindings: boolean, sort: PrSort = 'new', onlyOpen = false): Promise<PrSummary[]> {
    this.check(key);
    const list = FIXTURE_PRS.filter((p) => (!withFindings || p.findings > 0) && (!onlyOpen || p.state === 'open')).map((p) => ({ ...p }))
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
    const rank = { trouble: 0, rework: 1, clean: 2 } as const;
    return sort === 'trouble' ? list.sort((a, b) => rank[a.outcome ?? 'clean'] - rank[b.outcome ?? 'clean']) : list;
  }

  private after: World | null = null;
  private get afterData(): World { return (this.after ??= refactorWorld(this.worldData, this.moves)); }
  /** The town after the refactor proposal (the only fixture PR with `after`). */
  async afterWorld(key: string, prId: string): Promise<World> {
    this.check(key);
    if (this.custom || prId !== REFACTOR_PR) throw new ApiError('no_after_world', 'Ten pull request nie ma widoku „Po”.', 404);
    return structuredClone(this.afterData);
  }
  private splitData: FixtureSplit | null = null;
  private get split(): FixtureSplit {
    if (this.custom) throw new ApiError('not_found', 'Ten przykład nie ma planów podziału.', 404);
    return (this.splitData ??= new FixtureSplit(() => this.worldData, () => this.moves));
  }
  async splitList(key: string, path: string) { this.check(key); return normalizeSplitList(this.custom ? { enabled: false, reason: 'Ten przykład nie ma ocen.', items: [] } : this.split.list(path)); }
  async splitPlan(key: string, id: string) { this.check(key); return normalizeSplitPlan(this.split.plan(id)); }
  async splitOrder(key: string, body: SplitOrder) { this.check(key); return String(this.split.order(body as unknown as Record<string, unknown>)); }
  async splitApprove(key: string, id: string, body: { options: string[]; implement: boolean; note: string }) {
    this.check(key);
    const r = this.split.approve(id, body);
    return { summary: String(r.summary), issues: r.issues as number[] };
  }
  async splitWorld(key: string, id: string) { this.check(key); return structuredClone(this.split.after(id)); }
  /** A page of its own per story (the fixture has no Storybook build); one story fails on purpose. */
  preview(_key: string, storyId: string): PreviewFrame { return { srcdoc: fixturePreviewPage(storyId) }; }

  private load(prId: string): Turn {
    const base = this.custom ? fixtureTurn(prId, null) : prId === REFACTOR_PR ? this.refactorTurn() : fixtureTurn(prId, this.worldData);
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

  private refactorTurn(): Turn | null {
    const t = fixtureTurn(REFACTOR_PR, this.worldData);
    if (!t) return null;
    const after = this.afterData;
    return { ...t, steps: refactorSteps(after), after: true, contexts: refactorContexts(this.worldData, after), plan: refactorPlan(this.worldData, after) };
  }

  /** The change card of one file of a fixture PR (computed from the turn and the sample world). */
  async change(key: string, prId: string, path: string): Promise<ChangeDetail> {
    this.check(key);
    if (this.custom) throw new ApiError('not_found', 'Nie ma takiego pull requesta.', 404);
    return structuredClone(fixtureChangeDetail(this.load(prId), this.worldData, path));
  }
  async turn(key: string, prId: string): Promise<Turn> { this.check(key); return structuredClone(this.load(prId)); }
  async decide(key: string, prId: string, eventId: string, action: Action | null): Promise<Turn> {
    this.check(key); return this.wrap(() => decide(this.load(prId), eventId, action));
  }
  async phase(key: string, prId: string, phase: Phase): Promise<Turn> {
    this.check(key); return this.wrap(() => setPhase(this.load(prId), phase));
  }
  async reset(key: string, prId: string): Promise<Turn> { this.check(key); return this.wrap(() => reset(this.load(prId))); }

  private ins: Insights | null = null;
  /** The owner's view of the invented shop (the model catalogue has none). */
  async insights(key: string, _days: number): Promise<Insights | null> {
    this.check(key);
    if (this.custom) return null;
    return structuredClone((this.ins ??= buildFixtureInsights(this.worldData, NOW, { rules: this.rules, ratings: this.ratings })));
  }

  private readKV<T>(k: string, d: T): T { try { const v = this.kv.getItem(k); return v ? (JSON.parse(v) as T) : d; } catch { return d; } }
  private get rules(): FlowRule[] { return this.readKV<FlowRule[]>('codecity:fixture:rules', []); }
  private get ratings(): Record<string, StopRating> { return this.readKV<Record<string, StopRating>>('codecity:fixture:ratings', {}); }

  async rateStop(key: string, stopId: string, rating: 'useful' | 'noise' | null): Promise<Insights | null> {
    this.check(key);
    const r = this.ratings;
    if (rating) r[stopId] = { rating, at: NOW.toISOString() }; else delete r[stopId];
    this.kv.setItem('codecity:fixture:ratings', JSON.stringify(r));
    this.ins = null;
    return this.insights(key, 30);
  }
  async plan(key: string): Promise<Plan | null> { this.check(key); return fixturePlan(this.worldData, this.rules); }
  async setRule(key: string, rule: { fromAreaId: string; toAreaId: string; verdict: 'allow' | 'forbid'; note: string }): Promise<Plan> {
    this.check(key);
    const rules = this.rules.filter((r) => !(r.fromAreaId === rule.fromAreaId && r.toAreaId === rule.toAreaId));
    rules.push({ id: 'rule-' + hashStr(rule.fromAreaId + '>' + rule.toAreaId).toString(36), ...rule, note: rule.note.slice(0, 200), createdAt: new Date().toISOString() });
    this.kv.setItem('codecity:fixture:rules', JSON.stringify(rules));
    this.ins = null;
    return fixturePlan(this.worldData, rules);
  }
  async deleteRule(key: string, id: string): Promise<Plan> {
    this.check(key);
    const rules = this.rules.filter((r) => r.id !== id);
    this.kv.setItem('codecity:fixture:rules', JSON.stringify(rules));
    this.ins = null;
    return fixturePlan(this.worldData, rules);
  }
  async chronicle(key: string, weeks: number): Promise<Chronicle | null> {
    this.check(key);
    if (this.custom) return null;
    return fixtureChronicle(this.worldData, weeks, NOW);
  }
  async refactorDraft(key: string, areaId: string): Promise<IssueDraft> {
    this.check(key);
    const ins = await this.insights(key, 30);
    const d = ins ? fixtureDraft(this.worldData, ins, areaId) : null;
    if (!d) throw new ApiError('not_found', 'To osiedle nie jest w rankingu.', 404);
    return d;
  }
}

const stemOf = (b: Building) => b.name.replace(/\..*$/, '');

/** Exports of a fixture file: the component, hook, store or client functions, or the module's main functions. */
function exportsOf(b: Building, fns: FunctionInfo[]): ExportInfo[] {
  const stem = stemOf(b);
  switch (b.kind) {
    case 'page': case 'component': case 'layout':
      return [{ name: stem, kind: 'component', line: 12 }, ...(b.kind === 'component' ? [{ name: stem + 'Props', kind: 'type' as const, line: 4 }] : [])];
    case 'hook': return [{ name: stem, kind: 'function', line: 6 }];
    case 'store': return [{ name: stem, kind: 'const', line: 9 }, { name: 'use' + stem[0].toUpperCase() + stem.slice(1), kind: 'function', line: 40 }];
    case 'entry': return [];
    default: {
      const out: ExportInfo[] = fns.slice(0, 4).map((f) => ({ name: f.name, kind: 'function', line: f.line }));
      if (b.kind === 'service' && b.path.endsWith('.py')) out.unshift({ name: stem[0].toUpperCase() + stem.slice(1) + 'Service', kind: 'class', line: 3 });
      return out;
    }
  }
}

/** Props of the main component (or parameters of the main function): the catalogue's table, else generic ones. */
function propsOf(b: Building, fns: FunctionInfo[]): PropInfo[] {
  const key = Object.keys(PROPS).find((k) => b.path.endsWith('/' + k));
  const parse = (spec: string): PropInfo => {
    const i = spec.indexOf(':');
    const name = spec.slice(0, i), type = spec.slice(i + 1);
    return name.endsWith('?') ? { name: name.slice(0, -1), type, optional: true } : { name, type, optional: false };
  };
  if (key) return PROPS[key].map(parse);
  if (b.kind === 'component') return [{ name: 'className', type: 'string', optional: true }, { name: 'children', type: 'ReactNode', optional: true }];
  if (b.kind === 'page' || b.kind === 'layout' || b.kind === 'entry' || b.kind === 'infra') return [];
  if (b.path.endsWith('.py') && fns.length) return [{ name: 'db', type: 'Session', optional: false }, { name: 'limit', type: 'int', optional: true }];
  return fns.length ? [{ name: 'input', type: 'unknown', optional: false }] : [];
}
