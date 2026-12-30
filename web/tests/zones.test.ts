// The zoning colours of the ground (logic/zones.ts).
import { describe, expect, it } from 'vitest';
import { districtZones, ZONES } from '../src/logic/zones';

const a = (path: string, parent: string | null = null, cityId = 'c') => ({ id: path, parentId: parent, path, cityId, central: false });

describe('zones', () => {
  it('districts of a city differ, their estates share the zone', () => {
    const z = districtZones([a('api'), a('core'), a('ui'), a('ui/forms', 'ui'), a('ui/forms/x', 'ui/forms')]);
    expect(new Set([z.get('api'), z.get('core'), z.get('ui')]).size).toBe(3);
    expect(z.get('ui/forms')).toBe(z.get('ui'));
    expect(z.get('ui/forms/x')).toBe(z.get('ui'));
  });
  it('a wrapper district stays neutral, its estates get their own zones', () => {
    const z = districtZones([a('src'), a('src/a', 'src'), a('src/b', 'src'), a('src/c', 'src'), a('src/c/d', 'src/c')]);
    expect(z.get('src')).toBeNull();
    expect(new Set(['src/a', 'src/b', 'src/c'].map((x) => z.get(x))).size).toBe(3);
    expect(z.get('src/c/d')).toBe(z.get('src/c'));
  });
  it('more districts than zones: every area still has one', () => {
    const many = Array.from({ length: 20 }, (_, i) => a('d' + i));
    const z = districtZones(many);
    expect(many.every((x) => { const v = z.get(x.id); return v !== null && v !== undefined && v >= 0 && v < ZONES; })).toBe(true);
  });
});
