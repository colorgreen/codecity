// Lookups over a World: ids to objects, routes per gate, endpoint and building, the area tree, shapes and roads.
import type { Area, Bridge, Building, City, Endpoint, Gate, Road, Route, Shape, World } from '../types';
import { AreaTree } from './areas';
import { AbsIndex } from './abstractions';

export class WorldIndex {
  bIndex = new Map<string, number>();
  gates = new Map<string, Gate>();
  bridges = new Map<string, Bridge>();
  endpoints = new Map<string, { gate: Gate; ep: Endpoint }>();
  shapes = new Map<string, Shape>();
  cities = new Map<string, City>();
  roads = new Map<string, Road>();
  tree: AreaTree;
  routeIndex = new Map<string, number>();
  private byGate = new Map<string, number[]>();
  private byEndpoint = new Map<string, number[]>();
  private byBuilding = new Map<string, number[]>();
  gateByBuilding = new Map<string, Gate[]>();
  /** abstractions per building: declared, implemented, used (logic/abstractions.ts) */
  abs: AbsIndex;

  constructor(public world: World) {
    world.buildings.forEach((b, i) => this.bIndex.set(b.id, i));
    for (const g of world.gates) {
      this.gates.set(g.id, g);
      for (const ep of g.endpoints) this.endpoints.set(ep.id, { gate: g, ep });
      const list = this.gateByBuilding.get(g.buildingId) ?? [];
      list.push(g);
      this.gateByBuilding.set(g.buildingId, list);
    }
    for (const b of world.terrain?.bridges ?? []) this.bridges.set(b.id, b);
    for (const s of world.shapes) this.shapes.set(s.id, s);
    for (const c of world.cities) this.cities.set(c.id, c);
    for (const r of world.roads) this.roads.set(r.id, r);
    this.tree = new AreaTree(world.areas, world.buildings);
    this.abs = new AbsIndex(world.abstractions ?? []);
    const push = (m: Map<string, number[]>, k: string, i: number) => { const l = m.get(k); if (l) l.push(i); else m.set(k, [i]); };
    world.routes.forEach((r, i) => {
      this.routeIndex.set(r.id, i);
      push(this.byGate, r.gateId, i);
      push(this.byEndpoint, r.endpointId, i);
      push(this.byBuilding, r.fromBuildingId, i);
      if (r.toBuildingId !== r.fromBuildingId) push(this.byBuilding, r.toBuildingId, i);
    });
  }

  building(id: string | null | undefined): Building | undefined {
    if (!id) return undefined;
    const i = this.bIndex.get(id);
    return i === undefined ? undefined : this.world.buildings[i];
  }
  area(id: string | null | undefined): Area | undefined { return this.tree.area(id); }
  /** Deepest area of a building. */
  areaOf = (bid: string): string | undefined => this.building(bid)?.areaId;
  route(id: string): Route | undefined {
    const i = this.routeIndex.get(id);
    return i === undefined ? undefined : this.world.routes[i];
  }
  routesOfGate(id: string): number[] { return this.byGate.get(id) ?? []; }
  /** Routes over a bridge: the routes of every gate it carries. */
  routesOfBridge(id: string): number[] { return (this.bridges.get(id)?.gateIds ?? []).flatMap((g) => this.routesOfGate(g)); }
  /** The bridge (or pier) in front of a gate. */
  bridgeOfGate(g: Gate): Bridge | undefined { return (g.bridgeId ? this.bridges.get(g.bridgeId) : undefined) ?? [...this.bridges.values()].find((b) => b.gateIds.includes(g.id)); }
  routesOfEndpoint(id: string): number[] { return this.byEndpoint.get(id) ?? []; }
  routesOfBuilding(id: string): number[] { return this.byBuilding.get(id) ?? []; }
  /** Routes leaving or reaching any building of an estate's subtree. */
  routesOfArea(id: string): number[] {
    const inside = this.tree.subtree(id);
    const out: number[] = [];
    this.world.routes.forEach((r, i) => {
      if (inside.has(this.areaOf(r.fromBuildingId) ?? '') || inside.has(this.areaOf(r.toBuildingId) ?? '')) out.push(i);
    });
    return out;
  }

  centre(b: Building): { x: number; z: number } { return { x: b.x + b.w / 2, z: b.z + b.d / 2 }; }

  /** Gate whose endpoint function encloses a line of the gate's handler file (for anchoring events). */
  gateForLine(buildingId: string, line: number | null): Gate | null {
    if (line === null) return null;
    let best: { g: Gate; l: number } | null = null;
    for (const g of this.gateByBuilding.get(buildingId) ?? []) {
      for (const ep of g.endpoints) {
        if (ep.line <= line && line - ep.line <= 40 && (!best || ep.line > best.l)) best = { g, l: ep.line };
      }
    }
    return best?.g ?? null;
  }
}
