import { describe, expect, it } from 'vitest';
import { areaFlows, roadsOfArea, roadsOfBuilding, routeShapes, shapeTraffic, spokes } from '../src/logic/cargo';
import { groupUsage, sharedUsedBy, shareCount } from '../src/logic/shared';
import { AreaTree } from '../src/logic/areas';
import type { Area, Building, Road, Route } from '../src/types';

const A = (id: string, parentId: string | null, depth: number): Area =>
  ({ id, cityId: 'c', parentId, name: id, path: id, depth, rect: { x: 0, z: 0, w: 1, d: 1 }, buildings: 0, central: false });
const tree = new AreaTree([A('f', null, 0), A('orders', 'f', 1), A('cart', 'f', 1), A('shared', null, 0), A('ui', 'shared', 1)]);
const where: Record<string, string> = { list: 'orders', detail: 'orders', basket: 'cart', table: 'ui', api: 'shared' };
const areaOf = (b: string) => where[b];
const road = (id: string, from: string, to: string, cargo: string[] = []): Road => ({ id, from, to, scope: 'area', cargo });
const roads = [road('r1', 'list', 'table', ['t-Order']), road('r2', 'detail', 'table'), road('r3', 'basket', 'table', ['t-Cart']),
  road('r4', 'list', 'detail'), road('r5', 'list', 'api', ['t-Order', 't-Filter'])];
const route = (id: string, from: string, to: string, request: string | null, response: string | null): Route =>
  ({ id, fromBuildingId: from, toBuildingId: to, gateId: 'g', endpointId: 'e', points: [], cargo: { request, response } } as unknown as Route);
const routes = [route('q1', 'list', 'server', 's-OrderFilter', 's-OrderOut'), route('q2', 'server', 'basket', 's-Push', null)];

describe('cargo lookup', () => {
  it('lists the shapes of a route and the roads of a building', () => {
    expect(routeShapes(routes[0])).toEqual(['s-OrderFilter', 's-OrderOut']);
    expect(routeShapes(routes[1])).toEqual(['s-Push']);
    expect(roadsOfBuilding(roads, 'detail').map((r) => r.id)).toEqual(['r2', 'r4']);
  });
  it('keeps only roads crossing the estate border', () => {
    expect(roadsOfArea(roads, areaOf, tree, 'orders').map((r) => r.id)).toEqual(['r1', 'r2', 'r5']);
    expect(roadsOfArea(roads, areaOf, tree, 'f').map((r) => r.id)).toEqual(['r1', 'r2', 'r3', 'r5']);
  });
  it('counts what flows into and out of an estate', () => {
    const f = areaFlows({ roads, routes }, areaOf, tree, 'orders');
    // imports out of the estate bring the imported shapes in; the route sends the request out, the response comes in
    expect(f.inbound).toEqual([{ shapeId: 't-Order', count: 2 }, { shapeId: 's-OrderOut', count: 1 }, { shapeId: 't-Filter', count: 1 }]);
    expect(f.outbound).toEqual([{ shapeId: 's-OrderFilter', count: 1 }]);
    const g = areaFlows({ roads, routes }, areaOf, tree, 'ui');
    expect(g.outbound.map((x) => x.shapeId).sort()).toEqual(['t-Cart', 't-Order']);
    expect(g.inbound).toEqual([]);
  });
  it('finds every route and road carrying a shape', () => {
    expect(shapeTraffic({ roads, routes }, ['t-Order'])).toEqual({ routes: [], roads: ['r1', 'r5'] });
    expect(shapeTraffic({ roads, routes }, ['s-OrderOut', 't-Cart'])).toEqual({ routes: ['q1'], roads: ['r3'] });
    expect(shapeTraffic({ roads, routes }, [])).toEqual({ routes: [], roads: [] });
  });
});

describe('shared usage', () => {
  const b = (id: string, areaId: string, usedBy: string[]): Building => ({ id, areaId, usedBy, shared: usedBy.length >= 2 } as unknown as Building);
  const buildings = [b('table', 'ui', ['orders', 'cart', 'ui']), b('api', 'shared', ['orders', 'shared']), b('list', 'orders', [])];
  it('draws one spoke per using estate with its roads and cargo', () => {
    const s = spokes(roads, areaOf, 'table', ['orders', 'cart']);
    expect(s.map((x) => [x.areaId, x.roads.map((r) => r.id), x.cargo])).toEqual([['orders', ['r1', 'r2'], ['t-Order']], ['cart', ['r3'], ['t-Cart']]]);
  });
  it('groups users by district, biggest first', () => {
    expect(groupUsage(['orders', 'ui', 'cart'], tree)).toEqual([{ districtId: 'f', areaIds: ['orders', 'cart'] }, { districtId: 'shared', areaIds: ['ui'] }]);
  });
  it('lists the shared buildings an estate uses, excluding its own', () => {
    expect(sharedUsedBy(buildings, tree, 'orders').map((x) => x.id)).toEqual(['table', 'api']);
    expect(sharedUsedBy(buildings, tree, 'shared').map((x) => x.id)).toEqual([]);
    expect(shareCount(buildings[0])).toBe(3);
  });
});
