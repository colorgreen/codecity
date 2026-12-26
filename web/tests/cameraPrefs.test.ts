import { describe, expect, it } from 'vitest';
import { dragRotation, INVERT_H_KEY, INVERT_V_KEY, keyRotation, OLD_INVERT_KEY, readInvert, rotationSign, writeInvert, type PrefStore } from '../src/camera/prefs';

const store = (): PrefStore & { m: Map<string, string>; removeItem(k: string): void } => {
  const m = new Map<string, string>();
  return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
};
const modes = [{ h: false, v: false }, { h: false, v: true }, { h: true, v: false }, { h: true, v: true }];

describe('camera rotation direction', () => {
  it('defaults: horizontal not inverted, vertical inverted; each axis persists independently', () => {
    const s = store();
    expect(readInvert(s)).toEqual({ h: false, v: true });
    writeInvert(s, 'h', true);
    expect(s.m.get(INVERT_H_KEY)).toBe('1');
    expect(s.m.has(INVERT_V_KEY)).toBe(false);
    expect(readInvert(s)).toEqual({ h: true, v: true });
    writeInvert(s, 'v', false);
    expect(s.m.get(INVERT_V_KEY)).toBe('0');
    expect(readInvert(s)).toEqual({ h: true, v: false });
    expect(readInvert(null)).toEqual({ h: false, v: true });
    const broken: PrefStore = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
    expect(readInvert(broken)).toEqual({ h: false, v: true });
    expect(() => writeInvert(broken, 'h', true)).not.toThrow();
  });
  it('the old single key is ignored and removed', () => {
    for (const old of ['0', '1']) {
      const s = store();
      s.m.set(OLD_INVERT_KEY, old);
      expect(readInvert(s)).toEqual({ h: false, v: true });
      expect(s.m.has(OLD_INVERT_KEY)).toBe(false);
    }
  });
  it('default drag: right is opposite to the previous build, down is unchanged', () => {
    const d = readInvert(store());
    const r = dragRotation(100, 50, d);
    expect(r.yaw).toBeLessThan(0); // previous default build: yaw > 0
    expect(r.pitch).toBeGreaterThan(0); // previous default build: pitch > 0
  });
  it('each flag flips only its own axis', () => {
    expect(rotationSign(false)).toBe(-1);
    const base = dragRotation(10, 20, { h: false, v: false });
    expect(base.yaw).toBeCloseTo(-0.06);
    expect(base.pitch).toBeCloseTo(-0.1);
    const h = dragRotation(10, 20, { h: true, v: false });
    expect(h.yaw).toBeCloseTo(0.06);
    expect(h.pitch).toBeCloseTo(-0.1);
    const v = dragRotation(10, 20, { h: false, v: true });
    expect(v.yaw).toBeCloseTo(-0.06);
    expect(v.pitch).toBeCloseTo(0.1);
  });
  it('Q/E and R/F turn like dragging left/right and up/down in every mode', () => {
    for (const inv of modes) {
      const k = (o: object) => keyRotation({ q: false, e: false, r: false, f: false, ...o }, inv);
      expect(Math.sign(k({ q: true }).yaw)).toBe(Math.sign(dragRotation(-1, 0, inv).yaw));
      expect(Math.sign(k({ e: true }).yaw)).toBe(Math.sign(dragRotation(1, 0, inv).yaw));
      expect(Math.sign(k({ r: true }).pitch)).toBe(Math.sign(dragRotation(0, -1, inv).pitch));
      expect(Math.sign(k({ f: true }).pitch)).toBe(Math.sign(dragRotation(0, 1, inv).pitch));
    }
    expect(keyRotation({ q: true, e: false, r: true, f: false }, { h: false, v: false })).toEqual({ yaw: 1.4, pitch: 0.9 });
    expect(keyRotation({ q: true, e: false, r: true, f: false }, { h: true, v: true })).toEqual({ yaw: -1.4, pitch: -0.9 });
    expect(keyRotation({ q: true, e: false, r: true, f: false }, { h: false, v: true })).toEqual({ yaw: 1.4, pitch: -0.9 });
  });
});
