// Round 2b: the walk, the plan, the matrix, the chronicle, agent observations and the compact panel. Pure logic and
// the fixture contract; no DOM.
import { describe, expect, it } from 'vitest';
import { FixtureSource, type KV } from '../src/data/fixtureSource';
import { buildFixtureWorld } from '../src/data/fixtureWorld';
import { normalizeAgent, normalizeFlow, normalizePr } from '../src/data/normalize';
import { normalizeChronicle, normalizePlan } from '../src/data/normalizeInsights';
import { AreaTree } from '../src/logic/areas';
import { chronicleBars, defaultWeek, outcomeShares, playNext, repeatAreas, weekLabel, weekView } from '../src/logic/chronicle';
import { FLOW_MIN_FAR, flowLook } from '../src/logic/flows';
import { panelCaps } from '../src/logic/insights';
import { buildMatrix, groupOf, matrixGroups, orderRows } from '../src/logic/matrix';
import { planSummary, ruleFor, ruleStates } from '../src/logic/plan';
import { SPOT_CHECK_WHY, TourMachine, hitRate } from '../src/logic/tour';
import { decide, isObservation, needsDecision, splitEvents } from '../src/logic/turnRules';
import type { Area, ChronicleWeek, Flow, Plan, Stop, Turn, TurnEvent } from '../src/types';

const mem = (): KV => { const m = new Map<string, string>(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) }; };
const stop = (id: string, kind: Stop['kind'] = 'critical-area'): Stop => ({
  id, kind, title: id, reason: 'r', areaId: null, buildingId: null, flowId: null, prId: null, decisionId: null, actions: ['look'], rating: null,
});
const flow = (id: string, from: string, to: string, over: Partial<Flow> = {}): Flow => ({
  id, fromAreaId: from, toAreaId: to, fromCityId: 'c', toCityId: 'c', imports: 4, calls: 0, cargo: [], points: [], segments: [], flags: [], wiring: 0, ...over,
});
const area = (id: string, parentId: string | null, depth: number, buildings = 1): Area => ({
  id, cityId: 'c', parentId, name: id, path: id, depth, rect: { x: 0, z: 0, w: 1, d: 1 }, buildings, central: false, moved: false,
});

describe('the walk (TourMachine)', () => {
  it('walks forward and back, ends after the last stop and can come back from the end', () => {
    const m = new TourMachine();
    m.start([stop('a'), stop('b'), stop('c')]);
    expect(m.phase).toBe('walk');
    expect(m.current?.id).toBe('a');
    m.back();
    expect(m.index).toBe(0);
    m.next(); m.next();
    expect(m.current?.id).toBe('c');
    m.next();
    expect(m.phase).toBe('end');
    expect(m.current).toBeNull();
    m.next();
    expect(m.phase).toBe('end');
    m.back();
    expect(m.phase).toBe('walk');
    expect(m.current?.id).toBe('c');
  });

  it('an empty walk goes straight to the calm end', () => {
    const m = new TourMachine();
    m.start([]);
    expect(m.phase).toBe('end');
    expect(m.summary().unseen).toBe(0);
  });

  it('keeps a snapshot: later changes to the source stops do not move it', () => {
    const src = [stop('a'), stop('b')];
    const m = new TourMachine();
    m.start(src);
    src.pop();
    src[0].actions.push('order-refactor');
    expect(m.stops.length).toBe(2);
    expect(m.stops[0].actions).toEqual(['look']);
  });

  it('a judgement rates the stop and moves on; skip does not rate', () => {
    const m = new TourMachine();
    m.start([stop('a'), stop('b'), stop('c')]);
    expect(m.judge('useful')?.id).toBe('a');
    expect(m.stops[0].rating).toBe('useful');
    expect(m.current?.id).toBe('b');
    m.judge('skip');
    expect(m.stops[1].rating).toBeNull();
    m.judge('noise');
    expect(m.phase).toBe('end');
    expect(m.summary()).toMatchObject({ useful: 1, noise: 1, unrated: 1, unseen: 0 });
    // no judging from the end screen
    expect(m.judge('useful')).toBeNull();
  });

  it('pauses for a look or a turn and resumes at the same stop', () => {
    const m = new TourMachine();
    m.start([stop('a'), stop('b', 'site')]);
    m.next();
    m.pause('turn');
    expect(m.phase).toBe('turn');
    expect(m.walking).toBe(false);
    expect(m.paused).toBe(true);
    expect(m.current?.id).toBe('b');
    // judging is not possible while the card is away
    expect(m.judge('useful')).toBeNull();
    m.resume();
    expect(m.phase).toBe('walk');
    expect(m.current?.id).toBe('b');
    m.pause('look');
    m.resume();
    expect(m.current?.id).toBe('b');
    m.leave();
    expect(m.active).toBe(false);
    m.resume();
    expect(m.active).toBe(false);
  });

  it('logs rules (last verdict per flow, undo cancels) and drafts once', () => {
    const m = new TourMachine();
    m.start([stop('a')]);
    m.noteRule('f1', 'allow'); m.noteRule('f1', 'undo'); m.noteRule('f2', 'forbid'); m.noteRule('f2', 'allow');
    m.noteDraft('x'); m.noteDraft('x');
    expect(m.summary()).toMatchObject({ rules: 1, drafts: 1 });
  });

  it('takes ratings back from the server without reordering', () => {
    const m = new TourMachine();
    m.start([stop('a'), stop('b')]);
    m.syncRatings([{ ...stop('b'), rating: 'noise' }, { ...stop('z'), rating: 'useful' }]);
    expect(m.stops.map((s) => s.id)).toEqual(['a', 'b']);
    expect(m.stops[1].rating).toBe('noise');
  });

  it('reports the hit rate only once something was rated', () => {
    expect(hitRate(null)).toBeNull();
    expect(hitRate({ rated: 0, useful: 0 })).toBeNull();
    expect(hitRate({ rated: 5, useful: 4 })).toBe('Trafność obchodu: 4 z 5');
    expect(SPOT_CHECK_WHY).toContain('zieleń nie usypiała');
  });
});

describe('the plan applied to flows', () => {
  const flows = [
    flow('f1', 'a', 'b', { flags: ['mutual'] }),
    flow('f2', 'b', 'a', { flags: ['mutual', 'cycle'] }),
    flow('f3', 'a', 'c'),
    flow('f4', 'c', 'b', { flags: ['upward'] }),
  ];
  const plan: Plan = {
    rules: [
      { id: 'r1', fromAreaId: 'a', toAreaId: 'b', verdict: 'allow', note: '', createdAt: '' },
      { id: 'r2', fromAreaId: 'a', toAreaId: 'c', verdict: 'forbid', note: 'tylko przez serwis', createdAt: '' },
    ],
    forbidden: ['f3'], undecided: ['f2', 'f4'],
  };
  it('a rule wins, flagged flows without one are undecided, the rest have no state', () => {
    const st = ruleStates(flows, plan);
    expect(st.get('f1')).toBe('allowed');
    expect(st.get('f3')).toBe('forbidden');
    expect(st.get('f2')).toBe('undecided');
    expect(st.get('f4')).toBe('undecided');
    expect(ruleStates(flows, null).size).toBe(0);
    expect(ruleFor(plan.rules, flows[1])).toBeNull();
    expect(ruleFor(plan.rules, flows[2])?.note).toBe('tylko przez serwis');
  });
  it('summarises allowed, forbidden still standing and undecided strongest first', () => {
    const s = planSummary(flows, plan);
    expect(s.allowed).toBe(1);
    expect(s.forbiddenLive).toBe(1);
    expect(s.undecided.map((f) => f.id)).toEqual(['f2', 'f4']); // red cycle before amber upward
  });
  it('allowed flagged flows calm down, forbidden ones stay full and wider, also at far zoom', () => {
    const allowed = flowLook(flows[0], { far: false, state: 'normal', rule: 'allowed' });
    expect(allowed.tone).toBe('allowed');
    const forbidden = flowLook(flows[2], { far: true, state: 'normal', rule: 'forbidden' });
    expect(forbidden).toMatchObject({ tone: 'forbidden', alpha: 1, hidden: false });
    expect(forbidden.widthK).toBeGreaterThan(1);
  });
});

describe('calmer flows at far zoom', () => {
  it('clean flows go thin and translucent, small ones hide; flagged ones keep strength; the selected one regains it', () => {
    const clean = flow('c', 'a', 'b', { imports: 10 });
    const tiny = flow('t', 'a', 'b', { imports: FLOW_MIN_FAR - 1 });
    const bad = flow('b', 'a', 'b', { imports: 1, flags: ['cycle'] });
    const near = flowLook(clean, { far: false, state: 'normal' });
    const far = flowLook(clean, { far: true, state: 'normal' });
    expect(far.widthK).toBeLessThan(near.widthK);
    expect(far.alpha).toBeLessThan(near.alpha);
    expect(far.hidden).toBe(false);
    expect(flowLook(tiny, { far: true, state: 'normal' }).hidden).toBe(true);
    expect(flowLook(tiny, { far: false, state: 'normal' }).hidden).toBe(false);
    expect(flowLook(bad, { far: true, state: 'normal' })).toMatchObject({ widthK: 1, hidden: false });
    expect(flowLook(tiny, { far: true, state: 'on' })).toMatchObject({ widthK: 1, alpha: 1, hidden: false });
  });
});

describe('dependency matrix', () => {
  it('orders a DAG so every import lies below the diagonal (dependencies first)', () => {
    const w: Record<string, number> = { 'ui>core': 5, 'ui>lib': 2, 'core>lib': 7, 'app>ui': 3 };
    const order = orderRows(['app', 'core', 'lib', 'ui'], (u, v) => w[`${u}>${v}`] ?? 0);
    expect(order).toEqual(['lib', 'core', 'ui', 'app']);
    const pos = new Map(order.map((id, i) => [id, i]));
    for (const k of Object.keys(w)) { const [u, v] = k.split('>'); expect(pos.get(u)!).toBeGreaterThan(pos.get(v)!); }
  });
  it('a cycle leaves its lighter edge above the diagonal', () => {
    const w: Record<string, number> = { 'a>b': 9, 'b>a': 1 };
    const order = orderRows(['a', 'b'], (u, v) => w[`${u}>${v}`] ?? 0);
    expect(order).toEqual(['b', 'a']);
  });
  const tree = new AreaTree([area('web', null, 0, 6), area('ui', 'web', 1, 2), area('core', 'web', 1, 2), area('api', null, 0, 3)],
    [{ id: 'b1', areaId: 'ui' }, { id: 'b2', areaId: 'core' }, { id: 'b3', areaId: 'web' }, { id: 'b4', areaId: 'api' }, { id: 'b5', areaId: 'web' }, { id: 'b6', areaId: 'ui' }]);
  it('an expanded area is replaced by its sub-areas and a group of its own files', () => {
    const flat = matrixGroups(tree, 'c', new Set());
    expect(flat.map((g) => g.id).sort()).toEqual(['api', 'web']);
    expect(flat.find((g) => g.id === 'web')?.expandable).toBe(true);
    const open = matrixGroups(tree, 'c', new Set(['web']));
    expect(open.map((g) => g.id).sort()).toEqual(['api', 'core', 'own:web', 'ui']);
    const ids = new Set(open.map((g) => g.id));
    expect(groupOf(tree, ids, 'ui')).toBe('ui');
    expect(groupOf(tree, ids, 'web')).toBe('own:web');
    expect(groupOf(tree, new Set(['web', 'api']), 'core')).toBe('web');
  });
  it('counts imports row → column, marks flagged and ruled flows, counts what runs against the order', () => {
    const roads = [
      { id: 'r1', from: 'b1', to: 'b2', scope: 'city' as const, cargo: [] },
      { id: 'r2', from: 'b6', to: 'b2', scope: 'city' as const, cargo: [] },
      { id: 'r3', from: 'b2', to: 'b1', scope: 'city' as const, cargo: [] },
      { id: 'r4', from: 'b4', to: 'b3', scope: 'city' as const, cargo: [] },
      { id: 'r5', from: 'b1', to: 'b6', scope: 'area' as const, cargo: [] },
    ];
    const bArea: Record<string, string> = { b1: 'ui', b2: 'core', b3: 'web', b4: 'api', b5: 'web', b6: 'ui' };
    const flows = [flow('fu', 'ui', 'core', { flags: ['mutual'] }), flow('fc', 'core', 'ui', { flags: ['mutual'] })];
    const m = buildMatrix({ tree, cityId: 'c', expanded: new Set(['web']), roads, flows, areaOf: (b) => bArea[b], cityOf: () => 'c',
      rules: new Map([['fc', 'forbidden' as const]]) });
    const at = (r: string, c: string) => m.cells[m.headers.findIndex((h) => h.id === r)][m.headers.findIndex((h) => h.id === c)];
    expect(at('ui', 'core').count).toBe(2);
    expect(at('core', 'ui').count).toBe(1);
    expect(at('api', 'own:web').count).toBe(1);
    expect(at('ui', 'ui').count).toBe(0); // within a group: not shown
    expect(at('ui', 'core').mark).toBe('warn');
    expect(at('core', 'ui').mark).toBe('forbidden');
    expect(m.total).toBe(4);
    expect(m.above).toBe(1); // the lighter half of the ui ↔ core cycle
    expect(m.max).toBe(2);
  });
});

describe('chronicle', () => {
  const week = (start: string, prs: number, areas: ChronicleWeek['areas'], over: Partial<ChronicleWeek> = {}): ChronicleWeek => ({
    start, prs, costUsd: prs * 2, fixups: 0, failedWork: 0, areas, buildingIds: [], top: [], ...over,
  });
  const weeks = [
    week('2026-12-07', 4, [{ areaId: 'a', files: 3, prs: 4, outcome: 'clean' }], { buildingIds: ['b1'] }),
    week('2026-12-14', 10, [{ areaId: 'a', files: 2, prs: 6, outcome: 'rework' }, { areaId: 'b', files: 1, prs: 4, outcome: 'trouble' }],
      { fixups: 3, failedWork: 2, buildingIds: ['b1', 'b2'] }),
    week('2026-12-21', 0, []),
  ];
  it('bars: height by PRs of the busiest week, cost line, outcome shares summing to one', () => {
    const bars = chronicleBars(weeks);
    expect(bars.map((b) => b.height)).toEqual([0.4, 1, 0]);
    expect(bars[1].cost).toBe(1);
    expect(bars[1].label).toBe('14 gru');
    expect(bars[1].shares).toEqual({ trouble: 0.2, rework: 0.3, clean: 0.5 });
    expect(bars[0].shares.clean).toBe(1);
    expect(bars[2].empty).toBe(true);
    expect(Object.values(bars[2].shares).every((x) => x === 0)).toBe(true);
    expect(weekLabel('2026-01-05')).toBe('5 sty');
  });
  it('shares fall back to the estates when the week has no PR counters', () => {
    expect(outcomeShares({ areas: weeks[1].areas, top: [] })).toEqual({ clean: 0, rework: 0.6, trouble: 0.4 });
    // counters are capped by the PRs
    expect(outcomeShares({ areas: [], top: [], prs: 4, fixups: 9, failedWork: 1 })).toEqual({ trouble: 0.25, rework: 0.75, clean: 0 });
  });
  it('opens on the latest week with work; a week lights its buildings, tints its estates, compares with the previous', () => {
    expect(defaultWeek(weeks)).toBe(1);
    const v = weekView(weeks, 1, false);
    expect([...v.buildings]).toEqual(['b1', 'b2']);
    expect(v.outcome.get('b')).toBe('trouble');
    expect(v.repeat.size).toBe(0);
    expect([...weekView(weeks, 1, true).repeat]).toEqual(['a']);
    expect(weekView(weeks, 9, true).buildings.size).toBe(0);
    expect(repeatAreas(weeks[0], undefined).size).toBe(0);
  });
  it('plays week after week and stops at the end', () => {
    expect(playNext(0, 3)).toBe(1);
    expect(playNext(2, 3)).toBeNull();
  });
});

describe('agent observations are not findings', () => {
  const ev = (id: string, source: TurnEvent['source'], severity: TurnEvent['severity'] = 'warn'): TurnEvent => ({
    id, source, kind: source === 'agent' ? 'given-back' : 'bug', severity, title: id, detail: '', fix: '', file: '', line: null,
    buildingId: null, cityId: null, shapeIds: [], verdict: null, evidence: null,
  } as TurnEvent);
  const events = [ev('r1', 'review'), ev('o1', 'agent', 'info'), ev('o2', 'agent', 'bad'), ev('s1', 'smell')];
  it('splits them off, bad observations first, and never asks a decision for them', () => {
    expect(isObservation(events[1])).toBe(true);
    const { findings, observations } = splitEvents(events);
    expect(findings.map((e) => e.id)).toEqual(['r1', 's1']);
    expect(observations.map((e) => e.id)).toEqual(['o2', 'o1']);
    const t = { events, decisions: {} } as unknown as Turn;
    expect(needsDecision(t)).not.toContain('o1');
    expect(needsDecision(t)).not.toContain('o2');
  });
  it('refuses a decision on an observation', () => {
    const t = { events, decisions: {}, phase: 'inspect', budget: { crews: 3 } } as unknown as Turn;
    expect(() => decide(t, 'o1', 'fix')).toThrow();
  });
  it('the fixture has observations in turns, in the PR list and sorts trouble first', async () => {
    const src = new FixtureSource(mem());
    const t = await src.turn('kramik', 'pr-43');
    expect(t.agent?.outcome).toBeTruthy();
    const obs = t.events.filter(isObservation);
    expect(obs.length).toBeGreaterThan(0);
    expect(needsDecision(t).some((id) => obs.some((o) => o.id === id))).toBe(false);
    const prs = await src.prs('kramik', false, 'trouble');
    const rank = { trouble: 0, rework: 1, clean: 2 } as const;
    const ranks = prs.filter((p) => p.outcome).map((p) => rank[p.outcome!]);
    expect([...ranks].sort((a, b) => a - b)).toEqual(ranks);
    expect(prs.some((p) => (p.observations ?? 0) > 0)).toBe(true);
  });
});

describe('normalisation of the new fields', () => {
  it('fills defaults', () => {
    expect(normalizeFlow({ id: 'f' } as never, 0).wiring).toBe(0);
    expect(normalizeFlow({ id: 'f', wiring: 3 } as never, 0).wiring).toBe(3);
    expect(normalizePlan(null)).toEqual({ rules: [], forbidden: [], undecided: [] });
    expect(normalizePlan({ rules: [{ id: 'r', fromAreaId: 'a', toAreaId: 'b', verdict: 'forbid' }] }).rules[0]).toMatchObject({ verdict: 'forbid', note: '' });
    const ch = normalizeChronicle({ weeks: [{ start: '2026-12-14', prs: 2 }, { start: '2026-12-07', prs: 1 }] });
    expect(ch.weeks.map((w) => w.start)).toEqual(['2026-12-07', '2026-12-14']);
    expect(ch.weeks[0]).toMatchObject({ areas: [], top: [], buildingIds: [], costUsd: 0 });
    expect(normalizeAgent(null)).toBeNull();
    expect(normalizePr({ id: '1', title: 't' }).outcome ?? null).toBeNull();
  });
});

describe('fixture owner endpoints', () => {
  it('the walk has at most six stops, a spot check, and a forbidden flow comes back as a stop', async () => {
    const src = new FixtureSource(mem());
    const ins = (await src.insights('kramik', 30))!;
    expect(ins.tour.length).toBeGreaterThan(0);
    expect(ins.tour.length).toBeLessThanOrEqual(6);
    expect(ins.tour.filter((s) => s.kind === 'spot-check').length).toBe(1);
    const plan = (await src.plan('kramik'))!;
    expect(plan.undecided.length).toBeGreaterThan(0);
    const world = buildFixtureWorld();
    const target = world.flows.find((f) => f.id === plan.undecided[plan.undecided.length - 1])!;
    const after = await src.setRule('kramik', { fromAreaId: target.fromAreaId!, toAreaId: target.toAreaId!, verdict: 'forbid', note: '' });
    expect(after.forbidden).toContain(target.id);
    const ins2 = (await src.insights('kramik', 30))!;
    expect(ins2.tour.find((s) => s.kind === 'flow')?.flowId).toBe(target.id);
    const rule = after.rules[0];
    const back = await src.deleteRule('kramik', rule.id);
    expect(back.rules).toEqual([]);
  });
  it('a stop rated noise leaves the walk and counts in the hit rate', async () => {
    const src = new FixtureSource(mem());
    const ins = (await src.insights('kramik', 30))!;
    const s = ins.tour.find((x) => x.kind !== 'spot-check')!;
    const after = (await src.rateStop!('kramik', s.id, 'noise'))!;
    expect(after.tour.some((x) => x.id === s.id)).toBe(false);
    expect(after.tourStats).toMatchObject({ rated: 1, useful: 0 });
    const cleared = (await src.rateStop!('kramik', s.id, null))!;
    expect(cleared.tourStats).toMatchObject({ rated: 0 });
  });
  it('the chronicle has twelve weeks with work in the latest ones', async () => {
    const src = new FixtureSource(mem());
    const ch = (await src.chronicle('kramik', 12))!;
    expect(ch.weeks.length).toBe(12);
    expect(ch.weeks[defaultWeek(ch.weeks)].prs).toBeGreaterThan(0);
    expect(ch.weeks.every((w) => w.top.length <= 5 && w.buildingIds.length <= 150)).toBe(true);
  });
});

describe('panel compaction', () => {
  it('a short window shows compact rows with smaller caps', () => {
    expect(panelCaps(720)).toEqual({ dec: 2, rank: 3, site: 2, plan: 2, compact: true });
    expect(panelCaps(1000).compact).toBe(false);
    // the top three at most, whatever the height: the rest behind "Pokaż wszystkie"
    expect(Math.max(...Object.values(panelCaps(1000)).filter((v): v is number => typeof v === 'number'))).toBe(3);
  });
});
