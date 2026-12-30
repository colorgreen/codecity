import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildFixtureWorld } from '../src/data/fixtureWorld';
import { buildFixtureInsights, fixtureDraft } from '../src/data/fixtureInsights';
import { FixtureSource } from '../src/data/fixtureSource';
import { HttpSource, isMissingEndpoint, ApiError } from '../src/data/source';
import { normalizeInsights, normalizeDraft } from '../src/data/normalizeInsights';
import { copyText, fallbackCopy, type ClipboardEnv } from '../src/logic/clipboard';
import { Refresher } from '../src/app/insights';
import { estateOfArea } from '../src/logic/insights';
import { AreaTree } from '../src/logic/areas';

describe('fixture insights obey the contract', () => {
  const world = buildFixtureWorld();
  const ins = buildFixtureInsights(world);
  const n = ins.areas.length;
  const lv = (l: string) => ins.areas.filter((a) => a.level === l).length;
  it('keeps the attention budget and has every level', () => {
    expect(n).toBeGreaterThan(10);
    expect(lv('critical')).toBe(n < 20 ? 1 : Math.floor(n * 0.05));
    expect(lv('critical') + lv('bad')).toBeLessThanOrEqual(Math.floor(n * 0.2));
    for (const l of ['critical', 'bad', 'watch', 'ok']) expect(lv(l)).toBeGreaterThan(0);
    expect(ins.ranking.length).toBe(lv('critical') + lv('bad'));
    expect(ins.ranking.every((id) => ['critical', 'bad'].includes(ins.areas.find((a) => a.areaId === id)!.level))).toBe(true);
  });
  it('gives every signal a reason and parts within 0..1', () => {
    for (const a of ins.areas) {
      expect(a.reasons.length).toBeGreaterThan(0);
      expect(a.reasons.length).toBeLessThanOrEqual(3);
      for (const v of Object.values(a.parts)) expect(v >= 0 && v <= 1).toBe(true);
    }
  });
  it('puts every building into at most one ranked estate (the deepest)', () => {
    const tree = new AreaTree(world.areas, world.buildings);
    const byArea = new Map(ins.areas.map((a) => [a.areaId, a]));
    for (const b of world.buildings) {
      const chain = tree.chain(b.areaId).map((a) => a.id);
      const hits = chain.filter((id) => byArea.has(id));
      if (hits.length) expect(estateOfArea(chain, byArea)!.areaId).toBe(hits[hits.length - 1]);
    }
  });
  it('has three sites with different statuses and at least two decisions, one without a place', () => {
    expect(ins.sites).toHaveLength(3);
    expect(new Set(ins.sites.map((s) => s.status)).size).toBe(3);
    expect(ins.decisions.length).toBeGreaterThanOrEqual(2);
    expect(ins.decisions.some((d) => !d.areaIds.length && !d.buildingIds.length && !d.cityIds.length)).toBe(true);
    expect(ins.decisions.some((d) => d.cityIds.length && !d.areaIds.length)).toBe(true);
    for (const s of ins.sites) expect(s.buildingIds.length).toBeGreaterThan(0);
  });
  it('links the failed CI job only where CI is red', () => {
    for (const s of ins.sites) expect(!!s.ciUrl).toBe(s.status === 'ci-failing');
    expect(ins.sites.find((s) => s.prId === 'pr-43')!.ciUrl).toMatch(/^https:\/\/github\.com\/.+\/job\//);
  });
  it('builds a refactor draft from the template for a ranked estate', async () => {
    const d = fixtureDraft(world, ins, ins.ranking[0])!;
    expect(d.type).toBe('improvement');
    expect(d.body).toContain('bez zmiany zachowania');
    expect(d.body).toContain('## Kryteria akceptacji');
    const src = new FixtureSource();
    expect((await src.refactorDraft('kramik', ins.ranking[0])).title).toBe(d.title);
    await expect(src.refactorDraft('kramik', 'nope')).rejects.toMatchObject({ status: 404 });
  });
});

describe('insights loader tolerance', () => {
  afterEach(() => vi.unstubAllGlobals());
  const respond = (status: number, body: unknown) => vi.stubGlobal('fetch', vi.fn(async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })));
  it('answers null when the server has no such endpoint', async () => {
    respond(404, { error: { code: 'not_found', message: 'x' } });
    expect(await new HttpSource('api').insights('p', 30)).toBeNull();
    respond(405, '');
    expect(await new HttpSource('api').insights('p', 30)).toBeNull();
  });
  it('answers null for a body that is not insights (an HTML page)', async () => {
    respond(200, '<!doctype html><p>app</p>');
    expect(await new HttpSource('api').insights('p', 30)).toBeNull();
  });
  it('rejects on a real failure so the last good data stays', async () => {
    respond(500, { error: { code: 'boom', message: 'x' } });
    await expect(new HttpSource('api').insights('p', 30)).rejects.toBeInstanceOf(ApiError);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline'); }));
    await expect(new HttpSource('api').insights('p', 30)).rejects.toMatchObject({ code: 'network' });
    expect(isMissingEndpoint(new ApiError('x', 'x', 500))).toBe(false);
  });
  it('normalises a sparse answer: defaults, fractional counts, ranking of known critical/bad estates only', () => {
    const ins = normalizeInsights({
      areas: [{ areaId: 'a', score: '71', level: 'critical', parts: { churn: 2 }, raw: { fixups: 2.5, reworkPerPr: 0.8 } },
        { areaId: 'b', level: 'weird' }, { nope: 1 }],
      ranking: ['a', 'b', 'ghost', 'a'], decisions: [{ id: 101, question: 'Q?', options: ['x', { key: 'y', label: 'Y' }], ageHours: null, cityIds: ['c'] }],
      sites: [{ prId: 7, status: 'odd' }, { prId: 8, ciUrl: 'https://github.com/o/r/pull/8/checks' }, { prId: 9, ciUrl: 'javascript:alert(1)' }], totals: { costUsd: '1.5' },
    })!;
    expect(ins.areas).toHaveLength(2);
    expect(ins.areas[0]).toMatchObject({ score: 71, parts: { churn: 1, tangle: 0 }, raw: { fixups: 2.5, nloc: 0, reworkPerPr: 0.8 } });
    expect(ins.areas[1].level).toBe('ok');
    expect(ins.ranking).toEqual(['a']);
    expect(ins.decisions[0]).toMatchObject({ id: '101', ageHours: null, cityIds: ['c'], areaIds: [], options: [{ key: 'x', label: 'x' }, { key: 'y', label: 'Y' }] });
    expect(ins.sites[0]).toMatchObject({ prId: '7', status: 'open', buildingIds: [], ciUrl: null });
    expect(ins.sites.map((s) => s.ciUrl)).toEqual([null, 'https://github.com/o/r/pull/8/checks', null]);
    expect(ins.totals.costUsd).toBe(1.5);
    expect(ins.days).toBe(30);
    expect(ins.hasFriday).toBe(false);
    expect(normalizeInsights(null)).toBeNull();
    expect(normalizeInsights([1])).toBeNull();
    expect(normalizeDraft({ title: 'T', body: 'B' }, 'a')).toMatchObject({ type: 'improvement', areaId: 'a', components: [] });
    expect(normalizeDraft({}, 'a')).toBeNull();
  });
  it('the invented shop has an owner view', async () => {
    expect(await new FixtureSource().insights!('kramik', 30)).not.toBeNull();
  });
});

describe('refresh every 60 s while visible', () => {
  it('runs only when due and visible', () => {
    let now = 0, visible = true, runs = 0;
    const r = new Refresher(() => runs++, 60_000, () => visible, () => now);
    r.mark();
    now = 30_000; expect(r.tick()).toBe(false);
    now = 61_000; visible = false; expect(r.tick()).toBe(false);
    visible = true; expect(r.tick()).toBe(true);
    expect(runs).toBe(1);
    now = 90_000; expect(r.tick()).toBe(false);
  });
});

describe('clipboard with a fallback for plain http', () => {
  const fakeDoc = (execOk: boolean | 'throw') => {
    const log: string[] = [];
    const ta = { value: '', style: {} as Record<string, string>, setAttribute() {}, focus: () => log.push('focus'), select: () => log.push('select'),
      setSelectionRange: (a: number, b: number) => log.push(`range ${a}-${b}`), remove: () => log.push('remove') };
    const prev = { focus: () => log.push('refocus') };
    const doc = {
      activeElement: prev, body: { append: () => log.push('append') }, createElement: () => ta,
      execCommand: (c: string) => { log.push('exec ' + c + ' ' + ta.value); if (execOk === 'throw') throw new Error('no'); return execOk; },
    } as unknown as ClipboardEnv['doc'];
    return { doc, log };
  };
  it('uses the Clipboard API in a secure context', async () => {
    const writes: string[] = [];
    const { doc, log } = fakeDoc(true);
    expect(await copyText('abc', { secure: true, clipboard: { writeText: async (t) => void writes.push(t) }, doc })).toBe('clipboard');
    expect(writes).toEqual(['abc']);
    expect(log).toEqual([]);
  });
  it('falls back to a hidden textarea and execCommand on plain http', async () => {
    const { doc, log } = fakeDoc(true);
    expect(await copyText('treść', { secure: false, clipboard: null, doc })).toBe('fallback');
    expect(log).toEqual(['append', 'focus', 'select', 'range 0-5', 'exec copy treść', 'remove', 'refocus']);
  });
  it('falls back when the API refuses, and reports a failure honestly', async () => {
    const { doc } = fakeDoc(true);
    expect(await copyText('x', { secure: true, clipboard: { writeText: async () => { throw new Error('denied'); } }, doc })).toBe('fallback');
    expect(await copyText('x', { secure: false, clipboard: null, doc: fakeDoc(false).doc })).toBe('failed');
    const t = fakeDoc('throw');
    expect(fallbackCopy('x', t.doc)).toBe(false);
    expect(t.log).toContain('remove');
  });
});
