import { describe, expect, it } from 'vitest';
import { MODE_KEY, modeOf, otherMode, setModeParam, shownMode } from '../src/logic/mode';
import { readUrl, urlQuery, decodeSel } from '../src/app/state';
import { buildFixtureWorld } from '../src/data/fixtureWorld';
import { cartsFor, lineageCaption, lineageIds, lineageOf, measuredRows, placesText, trafficOfResource, trafficWidth } from '../src/logic/traffic';
import { roadLength } from '../src/logic/roadStats';
import { normalizeWorld } from '../src/data/normalize';
import type { Traffic, World } from '../src/types';

describe('map mode (Plan | Ruch)', () => {
  it('defaults to the plan and keeps "ruch" in the URL only', () => {
    expect(modeOf('')).toBe('plan');
    expect(modeOf('?mode=ruch')).toBe('ruch');
    expect(modeOf('?mode=whatever')).toBe('plan');
    expect(setModeParam(new URLSearchParams('mode=ruch&a=1'), 'plan').toString()).toBe('a=1');
    expect(setModeParam(new URLSearchParams(), 'ruch').toString()).toBe('mode=ruch');
    expect(otherMode('plan')).toBe('ruch');
    expect(MODE_KEY).toBe('t');
  });
  it('round-trips through the app URL state, the plan leaving no trace', () => {
    const s = readUrl('?project=ksef&mode=ruch&sel=tr:t-req-1');
    expect(s.mode).toBe('ruch');
    expect(s.sel).toEqual({ t: 'tr', id: 't-req-1' });
    expect(urlQuery(s)).toContain('mode=ruch');
    expect(readUrl('?' + urlQuery(s))).toEqual(s);
    expect(urlQuery({ ...s, mode: 'plan' })).not.toContain('mode');
    expect(decodeSel('tr:x')).toEqual({ t: 'tr', id: 'x' });
  });
  it('a turn always shows the plan', () => {
    expect(shownMode('ruch', true)).toBe('plan');
    expect(shownMode('ruch', false)).toBe('ruch');
    expect(shownMode('plan', false)).toBe('plan');
  });
});

describe('fixture traffic', () => {
  const w = buildFixtureWorld();
  it('has requests over bridges with responses back on reversed points', () => {
    const req = w.traffic.filter((t) => t.kind === 'request');
    expect(req.length).toBeGreaterThan(2);
    expect(req.every((t) => t.bridgeId && t.fromAreaId && t.toAreaId && t.measured === null)).toBe(true);
    for (const r of req) {
      const back = w.traffic.find((t) => t.kind === 'response' && t.bridgeId === r.bridgeId && t.fromAreaId === r.toAreaId && t.toAreaId === r.fromAreaId);
      expect(back, r.id).toBeTruthy();
      expect(back!.points[0]).toEqual(r.points[r.points.length - 1]);
    }
    // requests leave the web island and arrive on the api island
    expect(req.every((t) => t.fromCityId !== t.toCityId)).toBe(true);
  });
  it('has reads and writes for the mine (database) and the quarry (files)', () => {
    for (const rid of ['r-db', 'r-files']) {
      const lines = trafficOfResource(w.traffic, rid);
      expect(lines.some((t) => t.kind === 'write'), rid).toBe(true);
      expect(lines.some((t) => t.kind === 'read'), rid).toBe(true);
    }
    const res = w.resources.find((r) => r.id === 'r-db')!;
    const write = w.traffic.find((t) => t.kind === 'write' && t.resourceId === 'r-db')!;
    const read = w.traffic.find((t) => t.kind === 'read' && t.resourceId === 'r-db')!;
    // writes are deliveries into the resource, reads leave it
    const near = (p: [number, number]) => p[0] >= res.x - 30 && p[0] <= res.x + res.w + 30 && p[1] >= res.z - 30 && p[1] <= res.z + res.d + 30;
    expect(near(write.points[write.points.length - 1])).toBe(true);
    expect(near(read.points[0])).toBe(true);
    expect(write.toAreaId).toBeNull();
    expect(read.fromAreaId).toBeNull();
  });
  it('gives Product a clear lineage: writers into the database, several readers out of it', () => {
    const l = lineageOf(w.traffic, 'e-Product');
    expect(l.writers.length).toBeGreaterThanOrEqual(1);
    expect(l.readers.length).toBeGreaterThanOrEqual(3);
    expect(l.resources).toContain('r-db');
    expect(lineageIds(l).size).toBe(l.writes.length + l.reads.length + l.carries.length);
    expect(lineageCaption('Product', l)).toMatch(/^Product: zapisuj[eą] \d+ osiedl[eai]+, czytają \d+$/);
  });
  it('carries the road statistics', () => {
    const r = roadLength(w.stats.roads);
    expect(r!.total).toBeGreaterThan(100);
    expect(r!.title).toContain('Sieć dróg');
    expect(roadLength(null)).toBeNull();
    expect(roadLength({ lengthByLevel: {}, meanDetour: null })).toBeNull();
  });
});

describe('lineage and texts', () => {
  const line = (id: string, kind: Traffic['kind'], from: string | null, to: string | null, cargo: string[], resourceId: string | null = null): Traffic =>
    ({ id, kind, fromAreaId: from, toAreaId: to, resourceId, bridgeId: null, fromCityId: 'c', toCityId: 'c', count: 1, cargo, points: [[0, 0], [1, 1]], segments: [], measured: null });
  const tr = [
    line('w1', 'write', 'a', null, ['inv'], 'db'), line('w2', 'write', 'b', null, ['inv'], 'db'), line('w3', 'write', 'b', null, ['inv'], 'db'),
    line('r1', 'read', null, 'c', ['inv'], 'db'), line('r2', 'read', null, 'd', ['inv', 'x'], 'db'),
    line('q1', 'request', 'c', 'a', ['inv']), line('o1', 'read', null, 'e', ['x'], 'db'),
  ];
  it('selects producers, consumers and the carrying lines of a shape', () => {
    const l = lineageOf(tr, 'inv');
    expect(l.writers).toEqual(['a', 'b']);
    expect(l.readers).toEqual(['c', 'd']);
    expect(l.resources).toEqual(['db']);
    expect(l.carries.map((t) => t.id)).toEqual(['q1']);
    expect([...lineageIds(l)].sort()).toEqual(['q1', 'r1', 'r2', 'w1', 'w2', 'w3']);
    expect(lineageCaption('Invoice', l)).toBe('Invoice: zapisują 2 osiedla, czytają 2');
    expect(lineageCaption('X', lineageOf(tr, 'none'))).toContain('nie jedzie nigdzie');
    expect(lineageCaption('One', lineageOf([tr[0]], 'inv'))).toBe('One: zapisuje 1 osiedle');
  });
  it('speaks of places in the code, never load', () => {
    expect(placesText(1)).toBe('1 miejsce w kodzie');
    expect(placesText(3)).toBe('3 miejsca w kodzie');
    expect(placesText(12)).toBe('12 miejsc w kodzie');
    expect(trafficWidth(0)).toBeGreaterThan(0);
    expect(trafficWidth(1000)).toBeLessThanOrEqual(2.2);
    expect([cartsFor(1), cartsFor(3), cartsFor(9)]).toEqual([1, 2, 3]);
  });
  it('shows a measured block only when telemetry measured the line', () => {
    expect(measuredRows(null)).toBeNull();
    expect(measuredRows({ perMinute: null, p95Ms: null, errorRate: null })).toBeNull();
    const rows = measuredRows({ perMinute: 42.5, p95Ms: 118.4, errorRate: 0.012 })!;
    expect(rows.map((r) => r[0])).toEqual(['Na minutę', 'Czas p95', 'Błędy']);
    expect(rows[1][1]).toBe('118 ms');
    expect(rows[2][1]).toMatch(/^1,2%$/);
  });
});

describe('normalize tolerance for the new fields', () => {
  const city = { id: 'c1', name: 'Serwer', rect: { x: 0, z: 0, w: 50, d: 50 } };
  it('fills traffic and road stats for a world without them, and drops broken traffic lines', () => {
    const w = normalizeWorld({ cities: [city], buildings: [], roads: [], routes: [], gates: [], smells: [] } as unknown as World);
    expect(w.traffic).toEqual([]);
    expect(w.stats.roads ?? null).toBeNull();
    const w2 = normalizeWorld({ cities: [city], buildings: [], roads: [], routes: [], gates: [], smells: [],
      traffic: [{ id: 'ok', kind: 'read', points: [[0, 0], [3, 4]], count: 2.6, cargo: ['e'], measured: { perMinute: null, p95Ms: null, errorRate: null } },
        { id: 'bad-kind', kind: 'teleport', points: [[0, 0], [1, 1]] }, { id: 'short', kind: 'write', points: [[0, 0]] }],
      stats: { roads: { lengthByLevel: { avenue: 120, lane: 30 }, meanDetour: 1.3 } } } as unknown as World);
    expect(w2.traffic.map((t) => t.id)).toEqual(['ok']);
    expect(w2.traffic[0]).toMatchObject({ count: 3, measured: null, fromAreaId: null, resourceId: null, segments: [] });
    expect(roadLength(w2.stats.roads)!.total).toBe(150);
  });
});

