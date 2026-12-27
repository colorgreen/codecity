// Touch camera maths, the same as three's OrbitControls in the "Mieszkanie 3D" viewer (touches ONE = PAN,
// TWO = DOLLY_ROTATE, screenSpacePanning off, damping on) plus its two-finger twist. Rig yaw = OrbitControls theta,
// pitch = phi, r = radius. Pure so it can be tested against the real OrbitControls; not affected by the flip prefs.

/** OrbitControls damping: 5% of the remaining delta per frame at 60 fps, as a rate per second for CameraRig. */
export const GLIDE_RATE = -Math.log(1 - 0.05) * 60;

export interface Pair { d: number; a: number; mx: number; my: number }

/** Two touches: distance, twist angle (atan2 as in the reference) and centroid. */
export function pairOf(p: { x: number; y: number }, q: { x: number; y: number }): Pair {
  return { d: Math.hypot(q.x - p.x, q.y - p.y), a: Math.atan2(q.y - p.y, q.x - p.x), mx: (p.x + q.x) / 2, my: (p.y + q.y) / 2 };
}

/** One-finger drag of (dx, dy) px: target change on the ground, the map follows the finger (OrbitControls _pan). */
export function touchPan(dx: number, dy: number, view: { r: number; yaw: number }, fovDeg: number, height: number): { tx: number; tz: number } {
  const k = 2 * view.r * Math.tan((fovDeg / 2) * Math.PI / 180) / Math.max(1, height);
  const left = dx * k, up = dy * k;
  // camera right = (cos yaw, 0, -sin yaw); up x right = ground forward (-sin yaw, 0, -cos yaw)
  const c = Math.cos(view.yaw), s = Math.sin(view.yaw);
  return { tx: -left * c - up * s, tz: left * s - up * c };
}

/** Two-finger centroid drag of (dx, dy) px: orbit and tilt (OrbitControls rotateSpeed 1, "yes, height"). */
export function touchOrbit(dx: number, dy: number, height: number): { yaw: number; pitch: number } {
  const h = Math.max(1, height);
  return { yaw: -2 * Math.PI * dx / h, pitch: -2 * Math.PI * dy / h };
}

/** Pinch: distance factor towards the target (fingers apart = closer). */
export function pinchFactor(prevD: number, d: number): number { return prevD > 0 && d > 0 ? prevD / d : 1; }

/** Twist: change of the angle between the touches, applied as yaw (reference: offset.applyAxisAngle(UP, d)). */
export function twistDelta(prevA: number, a: number): number { return Math.atan2(Math.sin(a - prevA), Math.cos(a - prevA)); }
