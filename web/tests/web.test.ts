import { describe, expect, it } from 'vitest';
import { estateWeb, mutualFlow, mutualStreets, webSentence } from '../src/logic/web';
import { AreaTree } from '../src/logic/areas';
import { streetDir, type DepContext } from '../src/logic/deps';
import type { Area, Flow, Road, Street } from '../src/types';

const area = (id: string, parentId: string | null, depth: number, cityId = 'c'): Area => ({
  id, cityId, parentId, name: id, path: id, depth, rect: { x: 0, z: 0, w: 1, d: 1 }, buildings: 1, central: false, moved: false });
// api (with api/sub and api/other), db, core, and web on another island; main is the startup file, in core
const areas = [area('api', null, 0), area('api/sub', 'api', 1), area('api/other', 'api', 1), area('db', null, 0), area('db/x', 'db', 1), area('core', null, 0), area('web', null, 0, 'w')];
const at: Record<string, string> = { a1: 'api', a2: 'api/sub', a3: 'api/other', d1: 'db', d2: 'db/x', k1: 'core', main: 'core', w1: 'web' };
const tree = new AreaTree(areas, Object.entries(at).map(([id, areaId]) => ({ id, areaId })));
const areaOf = (b: string) => at[b], isEntry = (b: string) => b === 'main';
const R = (from: string, to: string): Pick<Road, 'from' | 'to'> => ({ from, to });

describe('how embedded an estate is', () => {
  const roads = [R('a1', 'd1'), R('a2', 'd2'), R('d2', 'a1'), R('a1', 'k1'), R('main', 'a1'), R('w1', 'a2'), R('a2', 'a1'), R('a2', 'a3')];
  it('counts the estates at the ends of its web, a partner once, across islands too', () => {
    const w = estateWeb('api', roads, tree, areaOf, isEntry);
    expect([...w.out].sort()).toEqual(['core', 'db']);
    expect([...w.in].sort()).toEqual(['db', 'web']);
    // the startup file wiring api is no dependency of core on it
    expect([...w.both]).toEqual(['db']);
  });
  it('a sub-estate has its own web: its siblings and the files of its parent, not the parent\'s partners', () => {
    const w = estateWeb('api/sub', roads, tree, areaOf, isEntry);
    expect([...w.out].sort()).toEqual(['api', 'api/other', 'db']);
    expect([...w.in]).toEqual(['web']);
    expect(w.both.size).toBe(0);
  });
  it('says it in one short line', () => {
    expect(webSentence({ out: 4, in: 11, both: 2 })).toBe('Zależy od 4 osiedli · używa go 11 · w obie strony 2');
    expect(webSentence({ out: 1, in: 1, both: 0 })).toBe('Zależy od 1 osiedla · używa go 1');
    expect(webSentence({ out: 6, in: 0, both: 0 })).toBe('Zależy od 6 osiedli');
    expect([1, 3, 5].map((n) => webSentence({ out: 0, in: n, both: 0 }))).toEqual(['Używa go 1 osiedle', 'Używa go 3 osiedla', 'Używa go 5 osiedli']);
    expect(webSentence({ out: 0, in: 0, both: 0 })).toBeNull();
  });
});

describe('mutual dependencies', () => {
  const roads: Record<string, Pick<Road, 'from' | 'to'>> = { r1: R('a1', 'd1'), r2: R('d2', 'a2'), r3: R('a1', 'k1'), r4: R('main', 'a1'), r5: R('w1', 'a1'), s1: R('a1', 'a9'), s2: R('a9', 'a1'), s3: R('a1', 'a8') };
  const where = (b: string) => at[b] ?? 'api';
  const road = (id: string) => roads[id];
  const st = (id: string, from: string, to: string, roadId: string, ends: Partial<Street> = {}): Street => ({
    id, roadIds: [roadId], fromBuildingId: null, toBuildingId: null, fromAreaId: from, toAreaId: to, count: 1, cargo: [], points: [], segments: [], ...ends });
  const find = (ctx: DepContext, list: Street[]) => [...mutualStreets(ctx, list, (s) => streetDir(ctx, s, road, where), road, where, isEntry)].map((i) => list[i].id);

  it('are an out and an in street between the same two estates; wiring by the startup file is none', () => {
    const ctx: DepContext = { t: 'a', id: 'api', inside: tree.subtree('api') };
    expect(find(ctx, [st('o', 'api', 'db', 'r1'), st('i', 'db', 'api', 'r2'), st('o2', 'api', 'core', 'r3'), st('i2', 'core', 'api', 'r4'), st('i3', 'web', 'api', 'r5')])).toEqual(['o', 'i']);
  });
  it('for a building: with another estate as a whole, inside its own estate file by file', () => {
    const ctx: DepContext = { t: 'b', id: 'a1' };
    const b = (f: string, t: string) => ({ fromBuildingId: f, toBuildingId: t });
    expect(find(ctx, [st('x', 'api', 'api', 's1', b('a1', 'a9')), st('y', 'api', 'api', 's2', b('a9', 'a1')), st('z', 'api', 'api', 's3', b('a1', 'a8'))])).toEqual(['x', 'y']);
    expect(find(ctx, [st('o', 'api', 'db', 'r1', { fromBuildingId: 'a1' })])).toEqual([]);
  });
  it('in the flows: the opposite flow exists and neither of the two is wiring alone', () => {
    const f = (id: string, over: Partial<Flow> = {}): Flow => ({ id, fromAreaId: 'x', toAreaId: 'y', fromCityId: 'c', toCityId: 'c', imports: 3, calls: 0, cargo: [], points: [], segments: [], flags: [], wiring: 0, ...over });
    const pair = (over: Partial<Flow>) => { const m = new Map([f('1', { reverse: { flowId: '2', imports: 3 } }), f('2', { reverse: { flowId: '1', imports: 3 }, ...over })].map((x) => [x.id, x])); return mutualFlow(m.get('1')!, (id) => m.get(id)); };
    expect(pair({})).toBe(true);
    expect(pair({ imports: 1, wiring: 1 })).toBe(false);
    expect(pair({ imports: 1, wiring: 1, calls: 2 })).toBe(true);
    expect(mutualFlow(f('1'), () => undefined)).toBe(false);
  });
});
