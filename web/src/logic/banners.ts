// Gate banners, pure: a gate's name banner shows only when it would read on screen; otherwise a plain pennant.

/** Width (px) on screen from which a banner's name reads. */
export const BANNER_MIN_PX = 60;
/** Once shown, a banner stays until it is this much narrower (no flicker at the threshold while zooming). */
const HYSTERESIS = 0.85;

export function bannerShown(px: number, focused: boolean, was = false, min = BANNER_MIN_PX): boolean {
  if (focused) return true;
  return px >= (was ? min * HYSTERESIS : min);
}
