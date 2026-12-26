import { describe, expect, it } from 'vitest';
import { DEFAULT_PAN_INVERT, PAN_H_KEY, PAN_V_KEY, panStep, readPanInvert, writePanInvert, dragRotation, INVERT_H_KEY, INVERT_V_KEY, keyRotation, OLD_INVERT_KEY, readInvert, rotationSign, writeInvert, type PrefStore } from '../src/camera/prefs';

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

describe('camera pan direction', () => {
  const axes0 = { fx: 0, fz: -1, rx: 1, rz: 0 }; // yaw 0
  const axes1 = { fx: -Math.sin(0.7), fz: -Math.cos(0.7), rx: Math.cos(0.7), rz: -Math.sin(0.7) };
  it('defaults: both axes inverted; each axis persists independently; rotation prefs unaffected', () => {
    const s = store();
    expect(readPanInvert(s)).toEqual({ h: true, v: true });
    expect(DEFAULT_PAN_INVERT).toEqual({ h: true, v: true });
    writePanInvert(s, 'h', false);
    expect(s.m.get(PAN_H_KEY)).toBe('0');
    expect(s.m.has(PAN_V_KEY)).toBe(false);
    expect(readPanInvert(s)).toEqual({ h: false, v: true });
    writePanInvert(s, 'v', false);
    expect(s.m.get(PAN_V_KEY)).toBe('0');
    expect(readPanInvert(s)).toEqual({ h: false, v: false });
    writePanInvert(s, 'h', true);
    expect(readPanInvert(s)).toEqual({ h: true, v: false });
    expect(readInvert(s)).toEqual({ h: false, v: true });
    expect(s.m.has(INVERT_H_KEY)).toBe(false);
    expect(readPanInvert(null)).toEqual({ h: true, v: true });
    const broken: PrefStore = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
    expect(readPanInvert(broken)).toEqual({ h: true, v: true });
    expect(() => writePanInvert(broken, 'v', false)).not.toThrow();
  });
  it('rotation writes do not touch pan keys', () => {
    const s = store();
    writeInvert(s, 'h', true);
    writeInvert(s, 'v', false);
    expect(s.m.has(PAN_H_KEY) || s.m.has(PAN_V_KEY)).toBe(false);
    expect(readPanInvert(s)).toEqual({ h: true, v: true });
  });
  it('not inverted is the original map-follows-pointer step; each flag flips only its own screen axis', () => {
    const grab = { x: 3, z: 5 }, now = { x: 1, z: 1 };
    expect(panStep(grab, now, axes0, { h: false, v: false })).toEqual({ tx: 2, tz: 4 });
    const h = panStep(grab, now, axes0, { h: true, v: false });
    expect(h.tx).toBeCloseTo(-2);
    expect(h.tz).toBeCloseTo(4);
    const v = panStep(grab, now, axes0, { h: false, v: true });
    expect(v.tx).toBeCloseTo(2);
    expect(v.tz).toBeCloseTo(-4);
    const both = panStep(grab, now, axes0, { h: true, v: true });
    expect(both.tx).toBeCloseTo(-2);
    expect(both.tz).toBeCloseTo(-4);
  });
  it('holds at any yaw: both inverted is exactly the negated original, one axis keeps the other component', () => {
    const grab = { x: 3, z: 5 }, now = { x: 1, z: 1 };
    const orig = panStep(grab, now, axes1, { h: false, v: false });
    expect(orig.tx).toBeCloseTo(2);
    expect(orig.tz).toBeCloseTo(4);
    const both = panStep(grab, now, axes1, { h: true, v: true });
    expect(both.tx).toBeCloseTo(-2);
    expect(both.tz).toBeCloseTo(-4);
    const h = panStep(grab, now, axes1, { h: true, v: false });
    const comp = (t: { tx: number; tz: number }, a: { x: number; z: number }) => t.tx * a.x + t.tz * a.z;
    const R = { x: axes1.rx, z: axes1.rz }, F = { x: axes1.fx, z: axes1.fz };
    expect(comp(h, R)).toBeCloseTo(-comp(orig, R));
    expect(comp(h, F)).toBeCloseTo(comp(orig, F));
  });
});
