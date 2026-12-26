import { describe, expect, it } from 'vitest';
import { KINDS, KIND_TOP } from '../src/logic/kinds';
import { MILL_HUB, MILL_SAIL, modelGeometry, sailsGeometry } from '../src/scene/models';

describe('procedural models', () => {
  for (const k of KINDS) {
    it(`${k}: stands on the ground inside its footprint, top matches KIND_TOP`, () => {
      const g = modelGeometry(k);
      const b = g.boundingBox!;
      expect(b.min.y).toBeGreaterThanOrEqual(-1e-6);
      expect(b.min.x).toBeGreaterThanOrEqual(-0.52);
      expect(b.max.x).toBeLessThanOrEqual(0.52);
      expect(b.min.z).toBeGreaterThanOrEqual(-0.52);
      expect(b.max.z).toBeLessThanOrEqual(0.52);
      const top = k === 'job' ? Math.max(b.max.y, MILL_HUB[1] + MILL_SAIL + 0.02) : b.max.y;
      expect(Math.abs(top - KIND_TOP[k])).toBeLessThan(0.03);
      for (const a of ['position', 'normal', 'color', 'glow']) expect(g.getAttribute(a)).toBeTruthy();
      expect(g.getAttribute('position').count / 3).toBeLessThan(900);
    });
  }
  it('windmill sails stay inside the footprint while turning', () => {
    const s = sailsGeometry();
    s.computeBoundingSphere();
    expect(s.boundingSphere!.radius).toBeLessThan(0.52);
    expect(MILL_HUB[1] - MILL_SAIL).toBeGreaterThan(0.2);
  });
});
