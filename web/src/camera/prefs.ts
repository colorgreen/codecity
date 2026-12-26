// Persistent camera preferences (localStorage). Pure helpers so the direction logic is testable.

export interface PrefStore { getItem(k: string): string | null; setItem(k: string, v: string): void }

/** Retired single-setting key; its value is ignored (and removed on load) so it cannot override the new defaults. */
export const OLD_INVERT_KEY = 'codecity:invertRotate';
export const INVERT_H_KEY = 'codecity:invertRotateH';
export const INVERT_V_KEY = 'codecity:invertRotateV';

export interface RotateInvert { h: boolean; v: boolean }

/**
 * Per-axis inversion of orbit rotation. "Not inverted" is the original client direction (drag right/down lowers
 * yaw/pitch). Defaults (nothing stored): horizontal not inverted (owner asked to flip the previous default),
 * vertical inverted (unchanged from the previous default).
 */
export const DEFAULT_INVERT: RotateInvert = { h: false, v: true };

function readFlag(store: PrefStore, key: string, def: boolean): boolean {
  const v = store.getItem(key);
  return v === null || v === undefined ? def : v !== '0';
}

export function readInvert(store: PrefStore | null | undefined): RotateInvert {
  try {
    if (!store) return { ...DEFAULT_INVERT };
    try { (store as Partial<Storage>).removeItem?.(OLD_INVERT_KEY); } catch { /* ignore */ }
    return { h: readFlag(store, INVERT_H_KEY, DEFAULT_INVERT.h), v: readFlag(store, INVERT_V_KEY, DEFAULT_INVERT.v) };
  } catch {
    return { ...DEFAULT_INVERT };
  }
}

export function writeInvert(store: PrefStore | null | undefined, axis: 'h' | 'v', invert: boolean): void {
  try { store?.setItem(axis === 'h' ? INVERT_H_KEY : INVERT_V_KEY, invert ? '1' : '0'); } catch { /* private mode: keep it for this session only */ }
}

/** Sign applied to a drag delta: the original client used -1 for both axes. */
export function rotationSign(invert: boolean): 1 | -1 { return invert ? 1 : -1; }

/** Yaw and pitch change for a drag of (dx, dy) pixels. */
export function dragRotation(dx: number, dy: number, inv: RotateInvert, rotSpeed = 0.006, tiltSpeed = 0.005): { yaw: number; pitch: number } {
  return { yaw: rotationSign(inv.h) * dx * rotSpeed, pitch: rotationSign(inv.v) * dy * tiltSpeed };
}

/**
 * Yaw and pitch rates (per second) for the held keys, consistent with dragging: Q turns like dragging left,
 * E like dragging right, R tilts like dragging up and F like dragging down.
 */
export function keyRotation(keys: { q: boolean; e: boolean; r: boolean; f: boolean }, inv: RotateInvert): { yaw: number; pitch: number } {
  const yaw = ((keys.e ? 1 : 0) - (keys.q ? 1 : 0)) * rotationSign(inv.h) * 1.4;
  const pitch = ((keys.f ? 1 : 0) - (keys.r ? 1 : 0)) * rotationSign(inv.v) * 0.9;
  return { yaw, pitch };
}

export function browserStore(): PrefStore | null {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}
