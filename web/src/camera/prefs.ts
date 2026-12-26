// Persistent camera preferences (localStorage). Pure helpers so the direction logic is testable.
//
// Since v2 a stored flag means "flip this axis relative to the default" (all toggles off = the defaults), under
// versioned keys, so new defaults always apply: values stored by older builds are ignored and removed.

export interface PrefStore { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem?(k: string): void }

/** Keys of older builds; ignored and removed on load so they cannot override the current defaults. */
export const RETIRED_KEYS = ['codecity:invertRotate', 'codecity:invertRotateH', 'codecity:invertRotateV', 'codecity:invertPanH', 'codecity:invertPanV'];

export type FlipAxis = 'rotH' | 'rotV' | 'panH' | 'panV';
export const FLIP_AXES: FlipAxis[] = ['rotH', 'rotV', 'panH', 'panV'];
export const FLIP_KEYS: Record<FlipAxis, string> = {
  rotH: 'codecity:camera:v2:flipRotateH', rotV: 'codecity:camera:v2:flipRotateV',
  panH: 'codecity:camera:v2:flipPanH', panV: 'codecity:camera:v2:flipPanV',
};
export type CameraFlips = Record<FlipAxis, boolean>;
export const NO_FLIPS: CameraFlips = { rotH: false, rotV: false, panH: false, panV: false };

export interface RotateInvert { h: boolean; v: boolean }
export interface PanInvert { h: boolean; v: boolean }

/**
 * Orbit rotation relative to the original client direction (drag right/down lowered yaw/pitch). Defaults: horizontal
 * not inverted (as in the previous build) and, since v2, vertical not inverted either: a drag downwards now tilts the
 * camera up towards the top-down view (the previous build tilted it down to the street).
 */
export const DEFAULT_INVERT: RotateInvert = { h: false, v: false };
/** Drag panning: both axes inverted relative to the original map-follows-pointer direction (unchanged). */
export const DEFAULT_PAN_INVERT: PanInvert = { h: true, v: true };

export function readFlips(store: PrefStore | null | undefined): CameraFlips {
  const out = { ...NO_FLIPS };
  if (!store) return out;
  try {
    for (const k of RETIRED_KEYS) { try { store.removeItem?.(k); } catch { /* ignore */ } }
    for (const a of FLIP_AXES) out[a] = store.getItem(FLIP_KEYS[a]) === '1';
  } catch { return { ...NO_FLIPS }; }
  return out;
}

export function writeFlip(store: PrefStore | null | undefined, axis: FlipAxis, flip: boolean): void {
  try {
    if (!store) return;
    if (flip) store.setItem(FLIP_KEYS[axis], '1');
    else if (store.removeItem) store.removeItem(FLIP_KEYS[axis]);
    else store.setItem(FLIP_KEYS[axis], '0');
  } catch { /* private mode: keep it for this session only */ }
}

export function resetFlips(store: PrefStore | null | undefined): CameraFlips {
  for (const a of FLIP_AXES) writeFlip(store, a, false);
  return { ...NO_FLIPS };
}

export function effectiveRotate(f: CameraFlips): RotateInvert { return { h: DEFAULT_INVERT.h !== f.rotH, v: DEFAULT_INVERT.v !== f.rotV }; }
export function effectivePan(f: CameraFlips): PanInvert { return { h: DEFAULT_PAN_INVERT.h !== f.panH, v: DEFAULT_PAN_INVERT.v !== f.panV }; }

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

/**
 * Target change for a drag whose ground point under the pointer moved from `now` to `grab` ("grab - now" is the
 * original map-follows-pointer step). Split along the screen-right and screen-up ground axes; an inverted axis flips sign.
 */
export function panStep(
  grab: { x: number; z: number }, now: { x: number; z: number },
  axes: { fx: number; fz: number; rx: number; rz: number }, inv: PanInvert,
): { tx: number; tz: number } {
  const dx = grab.x - now.x, dz = grab.z - now.z;
  const right = (dx * axes.rx + dz * axes.rz) * (inv.h ? -1 : 1);
  const fwd = (dx * axes.fx + dz * axes.fz) * (inv.v ? -1 : 1);
  return { tx: right * axes.rx + fwd * axes.fx, tz: right * axes.rz + fwd * axes.fz };
}

/** Polish one-line description of what a drag does now on an axis (shown next to each toggle). */
export function describeAxis(axis: FlipAxis, f: CameraFlips): string {
  const r = effectiveRotate(f), p = effectivePan(f);
  switch (axis) {
    case 'rotH': return r.h ? 'w prawo: kamera okrąża miasto w prawo' : 'w prawo: kamera okrąża miasto w lewo';
    case 'rotV': return r.v ? 'w dół: kamera schodzi do ulicy' : 'w dół: widok bardziej z góry';
    case 'panH': return p.h ? 'w prawo: kamera jedzie w prawo' : 'w prawo: mapa jedzie za kursorem';
    case 'panV': return p.v ? 'w dół: kamera jedzie w dół ekranu' : 'w dół: mapa jedzie za kursorem';
  }
}

export function browserStore(): PrefStore | null {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}
