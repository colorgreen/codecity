// The looks to choose from: the same map and window in several palettes. The choice is made with the strip "Wygląd" or
// `?look=<id>` and stays in the browser; the colours are fixed when the page loads. Colours of the window: looks.css.
export type LookId = 'poprzedni' | 'dachy' | 'akwarela' | 'mgla' | 'szalwia' | 'zmierzch';
export interface Look {
  label: string;
  /** saturation and darkness of the kinds' colours against the muted base (0 = as they are) */
  vivid: number;
  /** how much of the kind's colour the walls take, and how pale the far-away roofs are */
  wash: number; paper: number;
  /** always the dark window and map */
  dark?: boolean;
}
export const LOOKS: Record<LookId, Look> = {
  poprzedni: { label: 'Poprzedni', vivid: 0, wash: 0, paper: 0.7 },
  dachy: { label: 'Kolorowe dachy', vivid: 0.3, wash: 0.04, paper: 0.25 },
  akwarela: { label: 'Akwarela', vivid: 0.1, wash: 0.08, paper: 0.4 },
  mgla: { label: 'Mgła', vivid: 0.05, wash: 0.05, paper: 0.4 },
  szalwia: { label: 'Szałwia i piasek', vivid: 0.1, wash: 0.08, paper: 0.35 },
  zmierzch: { label: 'Zmierzch', vivid: 0.12, wash: 0.1, paper: 0.15, dark: true },
};
export const LOOK_IDS = Object.keys(LOOKS) as LookId[];
const KEY = 'codecity:look';

export function pickLook(search: string, stored: string | null): LookId {
  const ask = new URLSearchParams(search).get('look');
  return LOOK_IDS.find((l) => l === ask) ?? LOOK_IDS.find((l) => l === stored) ?? 'poprzedni';
}

function read(): LookId {
  if (typeof location === 'undefined') return 'poprzedni';
  let stored: string | null = null;
  try { stored = localStorage.getItem(KEY); } catch { /* private mode */ }
  const l = pickLook(location.search, stored);
  try { localStorage.setItem(KEY, l); } catch { /* private mode */ }
  return l;
}
export const LOOK: LookId = read();

export function chooseLook(l: LookId): void {
  try { localStorage.setItem(KEY, l); } catch { /* private mode */ }
  const u = new URL(location.href);
  u.searchParams.set('look', l);
  location.href = u.href;
}

/** A colour with more (k > 0) saturation around its own grey, a little darker. */
export function vivid(hex: number, k: number): number {
  if (!k) return hex;
  const c = [16, 8, 0].map((s) => (hex >> s) & 255), g = (c[0] + c[1] + c[2]) / 3;
  return c.reduce((a, v) => (a << 8) | Math.max(0, Math.min(255, Math.round((g + (v - g) * (1 + 3 * k)) * (1 - 0.3 * k)))), 0);
}
