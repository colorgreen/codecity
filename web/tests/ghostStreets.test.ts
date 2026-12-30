import { describe, expect, it } from 'vitest';
import { ghostLots, ghostNetwork, ghostRef, ghostStreets, planLinesToDoors } from '../src/logic/ghostStreets';
import { NetIndex } from '../src/logic/network';
import { planChangeBands, PlanChangeLayer } from '../src/scene/planChanges';
import { StreetLayer } from '../src/scene/streets';
import { DAY } from '../src/scene/theme';
import type { ChangeSite, Network, NetNode, PlanChanges, Segment, Turn } from '../src/types';

const node = (id: string, x: number, z: number, kind: NetNode['kind'] = 'junction', refId: string | null = null): NetNode => ({ id, x, z, kind, cityId: null, refId });
const seg = (id: string, a: NetNode, b: NetNode, level: Segment['level'] = 'lane'): Segment =>
  ({ id, a: a.id, b: b.id, level, cityId: null, points: [[a.x, a.z], [b.x, b.z]], routes: 0, imports: 0 });
// estate A (west) with the building S, an avenue between the entrances, estate B (east) with the building T
const dS = node('dS', 0, -2, 'door', 'S'), jS = node('jS', 0, 0), eA = node('eA', 20, 0, 'entrance', 'A');
const eB = node('eB', 40, 0, 'entrance', 'B'), jT = node('jT', 60, 0), dT = node('dT', 60, -2, 'door', 'T');
const NET: Network = { nodes: [dS, jS, eA, eB, jT, dT],
  segments: [seg('drS', jS, dS, 'drive'), seg('lA', jS, eA), seg('av', eA, eB, 'avenue'), seg('lB', eB, jT), seg('drT', jT, dT, 'drive')] };
const site = (x: number, z: number): ChangeSite => ({ x, z, w: 2, d: 2, areaId: 'A', cityId: 'c', kind: 'other', size: 1 });
const LOTS = [{ path: 'new.py', site: site(9, 3) }, { path: 'new2.py', site: site(14, 3) }];
const net = ghostNetwork(NET, LOTS);
const detail = {
  path: 'new.py',
  imports: [{ status: 'added' as const, path: 't.py', buildingId: 'T', areaId: 'B' }, { status: 'added' as const, path: 'new2.py', buildingId: null, areaId: 'A' },
    { status: 'removed' as const, path: 's.py', buildingId: 'S', areaId: 'A' }, { status: 'added' as const, path: 'nowhere.md', buildingId: null, areaId: null }],
  usedBy: [{ path: 's.py', buildingId: 'S', areaId: 'A' }],
};

describe('streets of a new file', () => {
  it('finds the ghosts of a turn, the latest change of a path', () => {
    const c = (path: string, buildingId: string | null, s: ChangeSite | null) => ({ path, buildingId, site: s });
    const turn = { steps: [{ changes: [c('a', null, site(0, 0)), c('b', 'B', null)] }, { changes: [c('a', 'A', null), c('d', null, site(1, 1)), c('e', null, null)] }] } as unknown as Turn;
    expect(ghostLots(turn).map((l) => l.path)).toEqual(['d']);
  });

  it('gives every ghost a door and a drive, leaving the network itself alone', () => {
    expect(ghostNetwork(NET, [])).toBe(NET);
    expect(NET.segments).toHaveLength(5);
    expect(net.nodes.find((n) => n.refId === ghostRef('new.py'))).toMatchObject({ x: 10, z: 3, kind: 'door' });
    expect(net.segments.some((s) => s.id === 'lA')).toBe(true);
    expect(net.segments.filter((s) => s.id.startsWith('lA/')).map((s) => s.points)).toEqual([[[0, 0], [10, 0]], [[10, 0], [15, 0]], [[15, 0], [20, 0]]]);
  });

  it('leads a drive to the own estate and never through a building', () => {
    const near = { ...seg('foreign', node('f0', 0, 6), node('f1', 20, 6)), areaId: 'B' }, own = { ...seg('own', jS, eA), areaId: 'A' };
    const wide: Network = { nodes: NET.nodes, segments: [near, own] };
    const turnOff = (town: Parameters<typeof ghostNetwork>[2]) => ghostNetwork(wide, [LOTS[0]], town).nodes.find((n) => n.id.startsWith('turn-'))!;
    expect(turnOff([]).z).toBe(0);                                        // 4 to the own lane, 2 to the other one
    expect(turnOff([{ x: 8, z: 1, w: 4, d: 1 }]).z).toBe(6);              // a building stands in the way
  });

  it('runs door to door in the direction of the import, to buildings and to other ghosts', () => {
    const by = new Map(ghostStreets(net, detail).map((s) => [s.kind + s.far, s]));
    expect([...by.keys()].sort()).toEqual(['inS', 'outT', 'outghost:new2.py']);
    expect(by.get('outT')!.points).toEqual([[10, 3], [10, 0], [15, 0], [20, 0], [40, 0], [60, 0], [60, -2]]);
    expect(by.get('inS')!.points).toEqual([[0, -2], [0, 0], [10, 0], [10, 3]]);
    expect(by.get('outghost:new2.py')!.points).toEqual([[10, 3], [10, 0], [15, 0], [15, 3]]);
    expect(ghostStreets(NET, detail)).toEqual([]);
  });

  it('leaves its own estate where paths never run through one that holds neither end', () => {
    const area: Record<string, string | null> = { drS: 'A', lA: 'A', av: null, lB: 'B', drT: 'B' };
    const town = ghostNetwork({ ...NET, segments: NET.segments.map((s) => ({ ...s, areaId: area[s.id] })) }, LOTS);
    expect(ghostStreets(town, detail).map((s) => s.kind + s.far).sort()).toEqual(['inS', 'outT', 'outghost:new2.py']);
  });

  it('is drawn on its own network, and the layer goes back to today\'s after it', () => {
    const layer = new StreetLayer(DAY, new NetIndex(NET), () => 2);
    layer.set(ghostStreets(net, detail), null, [], new NetIndex(net));
    expect(layer.drawn.some((b) => b.seg === 'drive-ghost:new.py')).toBe(true);
    layer.set([{ id: 'x', kind: 'out', points: [[0, 0], [20, 0]], segments: ['lA'], roadIds: ['r'], count: 1, cargo: [] }]);
    expect(layer.drawn.map((b) => b.seg)).toEqual(['lA']);
    layer.dispose();
  });
});

describe('plan lines inside the estates', () => {
  const plan = { basis: 'diff', note: null, endpoints: [], resources: [], dependencies: [{ status: 'modified', fromAreaId: 'A', toAreaId: 'B', fromCityId: 'c', toCityId: 'c',
    importsBefore: 1, importsAfter: 2, flowId: null, flags: [], examples: [{ from: 'new.py', to: 't.py' }], points: [[20, 0], [40, 0]], segments: ['av'] }] } as unknown as PlanChanges;
  const lines = planLinesToDoors(plan, net, (p) => (p === 't.py' ? 'T' : undefined));

  it('keep their colour from the importing file to the imported one', () => {
    const idx = new NetIndex(net);
    expect(lines[0].tails!.map((t) => t.segments)).toEqual([['drive-ghost:new.py', 'lA/2', 'lA/3'], ['lB', 'drT']]);
    const bands = planChangeBands(lines, idx, () => 2);
    expect(bands.map((b) => b.seg).sort()).toEqual(['av', 'drT', 'drive-ghost:new.py', 'lA/2', 'lA/3', 'lB']);
    expect(new Set(bands.map((b) => b.kind))).toEqual(new Set(['modified']));
    // from A to B all the way: every band travels east or along its drive
    expect(bands.filter((b) => b.seg.startsWith('l') || b.seg === 'av').every((b) => b.dir === 1)).toBe(true);
  });

  it('step back under the streets of a selection', () => {
    const layer = new PlanChangeLayer(new NetIndex(NET), () => 2);
    const orders = () => layer.group.children.map((m) => m.renderOrder);
    layer.set(lines, null, true, new NetIndex(net));
    expect(Math.max(...orders())).toBeLessThan(6);
    layer.set(lines, null, false, new NetIndex(net));
    expect(Math.min(...orders())).toBeGreaterThan(8);
    layer.dispose();
  });
});
