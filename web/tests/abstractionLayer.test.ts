import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { buildFixtureWorld } from '../src/data/fixtureWorld';
import { AbstractionLayer } from '../src/scene/abstractions';
import { AbsIndex, implLinks } from '../src/logic/abstractions';
import { DAY } from '../src/scene/theme';
import { sealedWalls } from '../src/scene/walls';

const world = buildFixtureWorld();
const ix = new AbsIndex(world.abstractions);
const bIndex = new Map(world.buildings.map((b, i) => [b.id, i]));
const drawn = (l: AbstractionLayer) => { let n = 0; l.group.traverse((o) => { if ((o as THREE.Mesh).isMesh || (o as THREE.LineSegments).isLineSegments) n++; }); return n; };
const layer = (setting: 'auto' | 'brama' | 'krzyz' | 'szkic') => new AbstractionLayer(world.buildings, world.areas, sealedWalls(world.areas, world.network), ix, setting, DAY);

describe('the abstraction layer of the fixture', () => {
  it('has every role, one style each by default', () => {
    expect(new Set(world.abstractions.map((a) => a.role))).toEqual(new Set(['port', 'strategy', 'base']));
    const l = layer('auto');
    // the base (Repository in core/db.py) is a blueprint: its solid model is hidden and its blueprint picks it
    const repo = bIndex.get(world.abstractions.find((a) => a.role === 'base')!.buildingId!)!;
    expect([...l.hidden]).toEqual([repo]);
    expect(l.meshes).toHaveLength(1);
    expect(drawn(l)).toBeLessThanOrEqual(5);
    l.dispose();
  });

  it('keeps the draw calls few in every style and hides all models only as blueprints', () => {
    for (const st of ['brama', 'krzyz', 'szkic'] as const) {
      const l = layer(st);
      expect(drawn(l)).toBeLessThanOrEqual(5);
      expect(l.hidden.size).toBe(st === 'szkic' ? new Set(world.abstractions.map((a) => a.buildingId)).size : 0);
      l.dispose();
    }
  });

  it('draws the selection links in one mesh, and nothing for a user', () => {
    const l = layer('auto');
    const port = world.abstractions.find((a) => a.role === 'port')!;
    l.setLinks(implLinks(ix, { t: 'b', id: port.implementations[1].buildingId! }, 'auto'), bIndex);
    const before = drawn(l);
    l.setLinks(implLinks(ix, { t: 'b', id: port.buildingId! }, 'auto'), bIndex);
    expect(drawn(l)).toBe(before);
    l.setLinks(implLinks(ix, { t: 'b', id: port.users[0] }, 'auto'), bIndex);
    expect(drawn(l)).toBe(before - 1);
    l.dispose();
  });

  it('draws a world whose only decorated abstraction is a port in an already walled estate', () => {
    const port = world.abstractions.find((a) => a.role === 'port')!;
    const areaId = world.buildings[bIndex.get(port.buildingId!)!].areaId;
    const wall = { ...sealedWalls(world.areas, world.network)[0], areaId };
    const l = new AbstractionLayer(world.buildings, world.areas, [wall], new AbsIndex([port]), 'auto', DAY);
    expect(l.group.getObjectByName('abstraction-decor')).toBeUndefined();
    expect(l.group.getObjectByName('abstraction-spokes')).toBeDefined();
    l.dispose();
  });

  it('names the building under a blueprint hit and nothing else', () => {
    const l = layer('szkic');
    const m = l.meshes[0];
    expect(l.ownerOf({ object: m, faceIndex: 0 } as unknown as THREE.Intersection)).toBeGreaterThanOrEqual(0);
    expect(l.ownerOf({ object: new THREE.Mesh(), faceIndex: 0 } as unknown as THREE.Intersection)).toBe(-1);
    l.setDetail(0.1);
    l.dispose();
  });
});
