// Persistent camera preferences (localStorage). Pure helpers so the direction logic is testable.

export interface PrefStore { getItem(k: string): string | null; setItem(k: string, v: string): void }

export const INVERT_KEY = 'codecity:invertRotate';

/**
 * Whether orbit rotation is inverted. The default (nothing stored) is the inverted direction the owner asked for:
 * dragging right turns the view the other way than the original client did.
 */
export function readInvert(store: PrefStore | null | undefined): boolean {
  try {
    const v = store?.getItem(INVERT_KEY);
    return v === null || v === undefined ? true : v !== '0';
  } catch {
    return true;
  }
}

export function writeInvert(store: PrefStore | null | undefined, invert: boolean): void {
  try { store?.setItem(INVERT_KEY, invert ? '1' : '0'); } catch { /* private mode: keep it for this session only */ }
}

/** Sign applied to drag deltas: the original client used -1 for both axes. */
export function rotationSign(invert: boolean): 1 | -1 { return invert ? 1 : -1; }

/** Yaw and pitch change for a drag of (dx, dy) pixels. */
export function dragRotation(dx: number, dy: number, invert: boolean, rotSpeed = 0.006, tiltSpeed = 0.005): { yaw: number; pitch: number } {
  const s = rotationSign(invert);
  return { yaw: s * dx * rotSpeed, pitch: s * dy * tiltSpeed };
}

/**
 * Yaw and pitch rates (per second) for the held keys, consistent with dragging: Q turns like dragging left,
 * E like dragging right, R tilts like dragging up and F like dragging down.
 */
export function keyRotation(keys: { q: boolean; e: boolean; r: boolean; f: boolean }, invert: boolean): { yaw: number; pitch: number } {
  const s = rotationSign(invert);
  const yaw = ((keys.e ? 1 : 0) - (keys.q ? 1 : 0)) * s * 1.4;
  const pitch = ((keys.f ? 1 : 0) - (keys.r ? 1 : 0)) * s * 0.9;
  return { yaw, pitch };
}

export function browserStore(): PrefStore | null {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}
