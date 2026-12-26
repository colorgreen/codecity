import { describe, expect, it } from 'vitest';
import {
  DEFAULT_INVERT, DEFAULT_PAN_INVERT, FLIP_AXES, FLIP_KEYS, NO_FLIPS, RETIRED_KEYS, describeAxis, dragRotation, effectivePan, effectiveRotate,
  keyRotation, panStep, readFlips, resetFlips, rotationSign, writeFlip, type PrefStore,
} from '../src/camera/prefs';

const store = (): PrefStore & { m: Map<string, string> } => {
  const m = new Map<string, string>();
  return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
};
const modes = [{ h: false, v: false }, { h: false, v: true }, { h: true, v: false }, { h: true, v: true }];

describe('camera direction defaults (v2)', () => {
  it('vertical rotation is flipped against the previous build, horizontal rotation and panning are unchanged', () => {
    expect(DEFAULT_INVERT).toEqual({ h: false, v: false });
    expect(DEFAULT_PAN_INVERT).toEqual({ h: true, v: true });
    const prevBuild = { h: false, v: true };
    const now = effectiveRotate(readFlips(store()));
    // a drag of 60 px downwards: the previous build tilted towards the horizon (pitch up), now towards top-down
    expect(dragRotation(0, 60, prevBuild).pitch).toBeGreaterThan(0);
    expect(dragRotation(0, 60, now).pitch).toBeLessThan(0);
    expect(dragRotation(0, 60, now).pitch).toBeCloseTo(-dragRotation(0, 60, prevBuild).pitch);
    expect(Math.sign(dragRotation(60, 0, now).yaw)).toBe(Math.sign(dragRotation(60, 0, prevBuild).yaw));
  });
  it('uses versioned keys: values stored by older builds are ignored and removed', () => {
    const s = store();
    for (const k of RETIRED_KEYS) s.m.set(k, '1');
    expect(readFlips(s)).toEqual(NO_FLIPS);
    for (const k of RETIRED_KEYS) expect(s.m.has(k)).toBe(false);
    for (const a of FLIP_AXES) expect(FLIP_KEYS[a]).toMatch(/^codecity:camera:v2:/);
    expect(new Set(Object.values(FLIP_KEYS)).size).toBe(4);
  });
  it('each toggle persists and flips exactly its own axis', () => {
    for (const a of FLIP_AXES) {
      const s = store();
      writeFlip(s, a, true);
      expect([...s.m.keys()]).toEqual([FLIP_KEYS[a]]);
      const f = readFlips(s);
      expect(f).toEqual({ ...NO_FLIPS, [a]: true });
      const r = effectiveRotate(f), p = effectivePan(f);
      expect(r.h).toBe(DEFAULT_INVERT.h !== (a === 'rotH'));
      expect(r.v).toBe(DEFAULT_INVERT.v !== (a === 'rotV'));
      expect(p.h).toBe(DEFAULT_PAN_INVERT.h !== (a === 'panH'));
      expect(p.v).toBe(DEFAULT_PAN_INVERT.v !== (a === 'panV'));
      writeFlip(s, a, false);
      expect(s.m.size).toBe(0);
    }
  });
  it('reset clears every toggle; broken storage falls back to the defaults', () => {
    const s = store();
    for (const a of FLIP_AXES) writeFlip(s, a, true);
    expect(resetFlips(s)).toEqual(NO_FLIPS);
    expect(readFlips(s)).toEqual(NO_FLIPS);
    const broken: PrefStore = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
    expect(readFlips(broken)).toEqual(NO_FLIPS);
    expect(readFlips(null)).toEqual(NO_FLIPS);
    expect(() => writeFlip(broken, 'rotV', true)).not.toThrow();
  });
  it('describes what a drag does now and the text changes with the toggle', () => {
    for (const a of FLIP_AXES) expect(describeAxis(a, NO_FLIPS)).not.toBe(describeAxis(a, { ...NO_FLIPS, [a]: true }));
    expect(describeAxis('rotV', NO_FLIPS)).toContain('z góry');
  });
});

describe('rotation and pan arithmetic', () => {
  it('each flag flips only its own axis', () => {
    expect(rotationSign(false)).toBe(-1);
    const base = dragRotation(10, 20, { h: false, v: false });
    expect(base.yaw).toBeCloseTo(-0.06);
    expect(base.pitch).toBeCloseTo(-0.1);
    expect(dragRotation(10, 20, { h: true, v: false }).yaw).toBeCloseTo(0.06);
    expect(dragRotation(10, 20, { h: false, v: true }).pitch).toBeCloseTo(0.1);
  });
  it('Q/E and R/F turn like dragging left/right and up/down in every mode', () => {
    for (const inv of modes) {
      const k = (o: object) => keyRotation({ q: false, e: false, r: false, f: false, ...o }, inv);
      expect(Math.sign(k({ q: true }).yaw)).toBe(Math.sign(dragRotation(-1, 0, inv).yaw));
      expect(Math.sign(k({ e: true }).yaw)).toBe(Math.sign(dragRotation(1, 0, inv).yaw));
      expect(Math.sign(k({ r: true }).pitch)).toBe(Math.sign(dragRotation(0, -1, inv).pitch));
      expect(Math.sign(k({ f: true }).pitch)).toBe(Math.sign(dragRotation(0, 1, inv).pitch));
    }
  });
  it('pan: not inverted follows the pointer; each flag flips only its own screen axis', () => {
    const axes0 = { fx: 0, fz: -1, rx: 1, rz: 0 };
    const grab = { x: 3, z: 5 }, now = { x: 1, z: 1 };
    expect(panStep(grab, now, axes0, { h: false, v: false })).toEqual({ tx: 2, tz: 4 });
    const h = panStep(grab, now, axes0, { h: true, v: false });
    expect(h.tx).toBeCloseTo(-2);
    expect(h.tz).toBeCloseTo(4);
    const v = panStep(grab, now, axes0, { h: false, v: true });
    expect(v.tx).toBeCloseTo(2);
    expect(v.tz).toBeCloseTo(-4);
  });
});
