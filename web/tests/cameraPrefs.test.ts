import { describe, expect, it } from 'vitest';
import { dragRotation, INVERT_KEY, keyRotation, readInvert, rotationSign, writeInvert, type PrefStore } from '../src/camera/prefs';

const store = (): PrefStore & { m: Map<string, string> } => {
  const m = new Map<string, string>();
  return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) };
};

describe('camera rotation direction', () => {
  it('defaults to the inverted direction and persists the choice', () => {
    const s = store();
    expect(readInvert(s)).toBe(true);
    writeInvert(s, false);
    expect(s.m.get(INVERT_KEY)).toBe('0');
    expect(readInvert(s)).toBe(false);
    writeInvert(s, true);
    expect(readInvert(s)).toBe(true);
    expect(readInvert(null)).toBe(true);
    const broken: PrefStore = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
    expect(readInvert(broken)).toBe(true);
    expect(() => writeInvert(broken, false)).not.toThrow();
  });
  it('the setting off keeps the original drag direction, on reverses both axes', () => {
    expect(rotationSign(false)).toBe(-1);
    const old = dragRotation(10, 20, false), inv = dragRotation(10, 20, true);
    expect(old.yaw).toBeCloseTo(-0.06);
    expect(old.pitch).toBeCloseTo(-0.1);
    expect(inv.yaw).toBeCloseTo(0.06);
    expect(inv.pitch).toBeCloseTo(0.1);
  });
  it('Q/E and R/F turn like dragging left/right and up/down in either mode', () => {
    for (const invert of [false, true]) {
      const q = keyRotation({ q: true, e: false, r: false, f: false }, invert);
      const e = keyRotation({ q: false, e: true, r: false, f: false }, invert);
      const r = keyRotation({ q: false, e: false, r: true, f: false }, invert);
      const f = keyRotation({ q: false, e: false, r: false, f: true }, invert);
      expect(Math.sign(q.yaw)).toBe(Math.sign(dragRotation(-1, 0, invert).yaw));
      expect(Math.sign(e.yaw)).toBe(Math.sign(dragRotation(1, 0, invert).yaw));
      expect(Math.sign(r.pitch)).toBe(Math.sign(dragRotation(0, -1, invert).pitch));
      expect(Math.sign(f.pitch)).toBe(Math.sign(dragRotation(0, 1, invert).pitch));
    }
    // the original client: Q increased yaw, R increased pitch
    expect(keyRotation({ q: true, e: false, r: true, f: false }, false)).toEqual({ yaw: 1.4, pitch: 0.9 });
    expect(keyRotation({ q: true, e: false, r: true, f: false }, true)).toEqual({ yaw: -1.4, pitch: -0.9 });
  });
});
