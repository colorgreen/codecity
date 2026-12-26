// Lookups over a World: ids to objects, routes per gate, endpoint and building.
import type { Building, City, District, Endpoint, Entity, Gate, Route, Schema, World } from '../types';

export class WorldIndex {
  bIndex = new Map<string, number>();
  gates = new Map<string, Gate>();
  endpoints = new Map<string, { gate: Gate; ep: Endpoint }>();
  entities = new Map<string, Entity>();
  schemas = new Map<string, Schema>();
  cities = new Map<string, City>();
  districts = new Map<string, District>();
  routeIndex = new Map<string, number>();
  private byGate = new Map<string, number[]>();
  private byEndpoint = new Map<string, number[]>();
  private byBuilding = new Map<string, number[]>();
  gateByBuilding = new Map<string, Gate[]>();

  constructor(public world: World) {
    world.buildings.forEach((b, i) => this.bIndex.set(b.id, i));
    for (const g of world.gates) {
      this.gates.set(g.id, g);
      for (const ep of g.endpoints) this.endpoints.set(ep.id, { gate: g, ep });
      const list = this.gateByBuilding.get(g.buildingId) ?? [];
      list.push(g);
      this.gateByBuilding.set(g.buildingId, list);
    }
    for (const e of world.entities) this.entities.set(e.id, e);
    for (const s of world.schemas) this.schemas.set(s.id, s);
    for (const c of world.cities) this.cities.set(c.id, c);
    for (const d of world.districts) this.districts.set(d.id, d);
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
  route(id: string): Route | undefined {
    const i = this.routeIndex.get(id);
    return i === undefined ? undefined : this.world.routes[i];
  }
  routesOfGate(id: string): number[] { return this.byGate.get(id) ?? []; }
  routesOfEndpoint(id: string): number[] { return this.byEndpoint.get(id) ?? []; }
  routesOfBuilding(id: string): number[] { return this.byBuilding.get(id) ?? []; }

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
