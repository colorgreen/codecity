// Round 3: phone and tablet layout, toasts, merged decision markers, exact chronicle counts, the walk's end screen and
// gate banners. Pure logic; no DOM.
import { describe, expect, it } from 'vitest';
import { normalizeChronicle } from '../src/data/normalizeInsights';
import { BANNER_MIN_PX, bannerShown } from '../src/logic/banners';
import { chronicleBars, chronicleGround, exactShares, outcomeShares, weekView } from '../src/logic/chronicle';
import { decisionGroupLabel, groupByPlace, mainCluster } from '../src/logic/insights';
import { freeArea, layoutMode, sheetRelease, swipeOf, visibleWidth } from '../src/logic/layout';
import { TOAST_MS, ToastQueue } from '../src/logic/toasts';
import { TourMachine, ratedLine, walkMinutes } from '../src/logic/tour';
import type { ChronicleWeek, Stop } from '../src/types';

const stop = (id: string): Stop => ({
  id, kind: 'critical-area', title: id, reason: 'r', areaId: null, buildingId: null, flowId: null, prId: null, decisionId: null, actions: ['look'], rating: null,
});
const week = (over: Partial<ChronicleWeek> = {}): ChronicleWeek => ({
  start: '2026-12-14', prs: 10, costUsd: 5, fixups: 3, failedWork: 1, areas: [], buildingIds: [], top: [], ...over,
});

describe('layout mode', () => {
  it('phone portrait and tablet portrait are sheets, a phone on its side is landscape, wide screens are desktop', () => {
    expect(layoutMode(390, 844)).toBe('sheet');
    expect(layoutMode(820, 1180)).toBe('sheet');
    expect(layoutMode(844, 390)).toBe('land');
    expect(layoutMode(1600, 1000)).toBe('desktop');
    expect(layoutMode(1180, 820)).toBe('desktop');
    // a short but narrow window is not "landscape"
    expect(layoutMode(400, 450)).toBe('sheet');
  });

  it('the free area drops docked bars and side sheets, ignores floating boxes and never collapses', () => {
    // top bar 0..60, bottom sheet from 500 on a 390×844 phone
    expect(freeArea(390, 844, [{ x0: 8, y0: 8, x1: 382, y1: 60 }, { x0: 0, y0: 500, x1: 390, y1: 844 }])).toEqual({ x0: 0, y0: 68, x1: 390, y1: 492 });
    // a side sheet on the right of a landscape phone
    expect(freeArea(844, 390, [{ x0: 480, y0: 60, x1: 844, y1: 390 }]).x1).toBe(472);
    // a bar stacked under the top bar (the turn bar on a phone) docks too, and so does a sheet's chip row above it
    const st = freeArea(390, 844, [{ x0: 6, y0: 64, x1: 384, y1: 214 }, { x0: 8, y0: 8, x1: 382, y1: 58 }, { x0: 0, y0: 768, x1: 390, y1: 844 }, { x0: 6, y0: 720, x1: 384, y1: 760 }]);
    expect(st.y0).toBe(222);
    expect(st.y1).toBe(712);
    // a small floating chip in the middle does not count
    expect(freeArea(800, 600, [{ x0: 300, y0: 280, x1: 400, y1: 320 }])).toEqual({ x0: 0, y0: 0, x1: 800, y1: 600 });
    // sheets covering nearly everything still leave 160×120
    const f = freeArea(390, 844, [{ x0: 0, y0: 0, x1: 390, y1: 400 }, { x0: 0, y0: 410, x1: 390, y1: 844 }]);
    expect(f.y1 - f.y0).toBeGreaterThanOrEqual(120);
  });

  it('a sheet closes when dragged far or flicked down, and stays otherwise', () => {
    expect(sheetRelease(130, 0.1, 500)).toBe('close');
    expect(sheetRelease(40, 0.9, 500)).toBe('close');
    expect(sheetRelease(40, 0.2, 500)).toBe('stay');
    expect(sheetRelease(20, 2, 500)).toBe('stay');
    // a short sheet closes after 30% of its height
    expect(sheetRelease(35, 0, 100)).toBe('close');
  });

  it('a horizontal swipe goes next (left) or back (right); short, vertical or very slow ones do nothing', () => {
    expect(swipeOf(-120, 10, 300)).toBe('next');
    expect(swipeOf(120, -10, 300)).toBe('back');
    expect(swipeOf(-40, 0, 200)).toBeNull();
    expect(swipeOf(-100, 90, 200)).toBeNull();
    expect(swipeOf(-200, 0, 5000)).toBeNull();
  });
});

describe('toast queue', () => {
  it('shows at most two, pushes the oldest out, and does not repeat the same message', () => {
    const q = new ToastQueue();
    const a = q.push('a', 'info', 0), b = q.push('b', 'info', 0);
    expect(q.items.map((t) => t.msg)).toEqual(['a', 'b']);
    const c = q.push('c', 'error', 10);
    expect(c.removed).toEqual([a.item.id]);
    expect(q.items.map((t) => t.msg)).toEqual(['b', 'c']);
    const again = q.push('b', 'info', 1000);
    expect(again.fresh).toBe(false);
    expect(again.item.id).toBe(b.item.id);
    expect(again.item.until).toBe(1000 + TOAST_MS.info);
    expect(q.items).toHaveLength(2);
  });

  it('messages go away after their time; errors stay longer', () => {
    const q = new ToastQueue();
    const i = q.push('i', 'info', 0), e = q.push('e', 'error', 0);
    expect(q.expire(TOAST_MS.info - 1)).toEqual([]);
    expect(q.expire(TOAST_MS.info)).toEqual([i.item.id]);
    expect(q.expire(TOAST_MS.error)).toEqual([e.item.id]);
    expect(q.items).toEqual([]);
    q.push('x', 'info', 0);
    q.remove(q.items[0].id);
    expect(q.items).toEqual([]);
  });
});

describe('merged decision markers', () => {
  it('decisions at the same place become one group, others stay apart', () => {
    const g = groupByPlace([{ id: 'a', x: 0, z: 0 }, { id: 'b', x: 10, z: 0 }, { id: 'c', x: 1, z: -1 }, { id: 'd', x: 0.5, z: 0.2 }]);
    expect(g.map((x) => x.map((y) => y.id))).toEqual([['a', 'c', 'd'], ['b']]);
    expect(groupByPlace([])).toEqual([]);
  });

  it('the label counts in Polish', () => {
    expect(decisionGroupLabel(1)).toBe('1 decyzja czeka na Ciebie');
    expect(decisionGroupLabel(3)).toBe('3 decyzje czekają na Ciebie');
    expect(decisionGroupLabel(5)).toBe('5 decyzji czeka na Ciebie');
    expect(decisionGroupLabel(12)).toBe('12 decyzji czeka na Ciebie');
    expect(decisionGroupLabel(22)).toBe('22 decyzje czekają na Ciebie');
  });

  it('the main cluster is the biggest group (first seen on a tie)', () => {
    const r = mainCluster(['a1', 'b1', 'b2', 'a2', 'c1', 'b3'], (x) => x[0]);
    expect(r).toEqual({ key: 'b', items: ['b1', 'b2', 'b3'], groups: 3 });
    expect(mainCluster(['a1', 'b1'], (x) => x[0])?.key).toBe('a');
    expect(mainCluster([], (x: string) => x)).toBeNull();
  });
});

describe('chronicle: exact counts with an estimate as fallback', () => {
  it('uses the exact outcome counts when the server sends them', () => {
    const w = week({ outcomes: { clean: 5, rework: 3, trouble: 2 } });
    expect(outcomeShares(w)).toEqual({ clean: 0.5, rework: 0.3, trouble: 0.2 });
    const bar = chronicleBars([w])[0];
    expect(bar.counts).toEqual({ clean: 5, rework: 3, trouble: 2 });
  });

  it('estimates from failed work and fixups without them (and has no counts to show)', () => {
    const w = week();
    expect(outcomeShares(w)).toEqual({ trouble: 0.1, rework: 0.3, clean: 0.6 });
    expect(chronicleBars([w])[0].counts).toBeNull();
    // all-zero counts are no counts
    expect(exactShares({ clean: 0, rework: 0, trouble: 0 })).toBeNull();
    expect(outcomeShares(week({ outcomes: { clean: 0, rework: 0, trouble: 0 } }))).toEqual({ trouble: 0.1, rework: 0.3, clean: 0.6 });
  });

  it('normalizes outcomes only when all three are counts', () => {
    const ch = normalizeChronicle({ weeks: [{
      start: '2026-12-14', prs: 4, outcomes: { clean: 2, rework: 1, trouble: 1 },
      areas: [{ areaId: 'a', prs: 2, outcome: 'trouble', outcomes: { clean: 1, rework: 0, trouble: 1 } }, { areaId: 'b', prs: 1, outcome: 'clean', outcomes: { clean: 1, rework: -1, trouble: 0 } }],
    }, { start: '2026-12-07', prs: 1, outcomes: { clean: 1 } }] });
    expect(ch.weeks[1].outcomes).toEqual({ clean: 2, rework: 1, trouble: 1 });
    expect(ch.weeks[0].outcomes).toBeUndefined();
    const v = weekView(ch.weeks, 1, false);
    expect(v.counts.get('a')).toEqual({ clean: 1, rework: 0, trouble: 1 });
    expect(v.counts.has('b')).toBe(false);
    expect(v.outcome.get('a')).toBe('trouble');
  });

  it('the ground tint is calm and strongest for trouble', () => {
    expect(chronicleGround('trouble').mix).toBeGreaterThan(chronicleGround('rework').mix);
    expect(chronicleGround('rework').mix).toBeGreaterThan(chronicleGround('clean').mix);
    for (const o of ['trouble', 'rework', 'clean', undefined] as const) expect(chronicleGround(o).mix).toBeLessThanOrEqual(0.4);
  });
});

describe('walk end screen', () => {
  it('"Dalej" without a rating counts as unrated, not skipped', () => {
    const m = new TourMachine();
    m.start([stop('a'), stop('b'), stop('c'), stop('d')]);
    m.judge('useful');
    m.judge('skip');
    m.judge('noise');
    m.judge('skip');
    expect(m.phase).toBe('end');
    const sm = m.summary();
    expect(sm).toMatchObject({ useful: 1, noise: 1, unrated: 2, unseen: 0 });
    expect(ratedLine(sm, m.stops.length)).toBe('Oceniono 2 z 4 przystanków (przydatne 1, szum 1, bez oceny 2)');
  });

  it('the line reads for one stop and without unrated ones', () => {
    expect(ratedLine({ useful: 1, noise: 0, unrated: 0 }, 1)).toBe('Oceniono 1 z 1 przystanku (przydatne 1, szum 0)');
  });

  it('starting again clears the ratings given in the walk', () => {
    const m = new TourMachine();
    const src = [stop('a'), stop('b')];
    m.start(src);
    m.judge('useful'); m.judge('noise');
    m.start(src);
    expect(m.phase).toBe('walk');
    expect(m.summary()).toMatchObject({ useful: 0, noise: 0, unrated: 2, unseen: 2 });
  });

  it('the invitation estimates the length', () => {
    expect(walkMinutes(6)).toBe(5);
    expect(walkMinutes(1)).toBe(1);
    expect(walkMinutes(0)).toBe(1);
  });
});

describe('gate banners', () => {
  it('show from 60 px on screen, or when focused, with a little hysteresis', () => {
    expect(BANNER_MIN_PX).toBe(60);
    expect(bannerShown(59, false)).toBe(false);
    expect(bannerShown(60, false)).toBe(true);
    expect(bannerShown(10, true)).toBe(true);
    expect(bannerShown(55, false, true)).toBe(true);
    expect(bannerShown(50, false, true)).toBe(false);
  });
});

describe('visibleWidth: what the card leaves of the map', () => {
  it('is the whole map without a card, and the part left of it with one', () => {
    expect(visibleWidth(296, 1600, null)).toBe(1304);
    expect(visibleWidth(296, 1600, 1120)).toBe(824);
  });
  it('ignores a card beside the map and never gets empty', () => {
    expect(visibleWidth(296, 1000, 1120)).toBe(704);
    expect(visibleWidth(296, 1600, 100)).toBe(1);
  });
});
