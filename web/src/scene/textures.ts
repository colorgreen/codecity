// Procedural canvas textures (no external assets).
import * as THREE from 'three';

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d')!];
}

export const BANNER_W = 512, BANNER_H = 128, ATLAS_COLS = 2, ATLAS_ROWS = 24;

function drawBanner(g: CanvasRenderingContext2D, x: number, y: number, text: string, night: boolean): void {
  const w = BANNER_W, hgt = BANNER_H;
  g.save();
  g.translate(x, y);
  // a plain name plate: light card, a hairline edge and a graphite name (dark plate and light name at night)
  g.fillStyle = night ? '#2c2f33' : '#f8f7f4';
  g.beginPath();
  g.roundRect(3, 3, w - 6, hgt - 28, 10);
  g.fill();
  g.strokeStyle = night ? '#6b6f75' : '#a9a59d';
  g.lineWidth = 4;
  g.stroke();
  g.fillStyle = night ? '#e8e9eb' : '#2b2e32';
  let size = 54;
  g.font = `bold ${size}px system-ui, sans-serif`;
  while (g.measureText(text).width > w - 40 && size > 20) { size -= 2; g.font = `bold ${size}px system-ui, sans-serif`; }
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, w / 2, (hgt - 22) / 2 + 1);
  g.restore();
}

/** A plain pennant without a name (gates too small on screen for their banner to read). */
function drawPennant(g: CanvasRenderingContext2D, x: number, y: number, night: boolean): void {
  g.save();
  g.translate(x, y);
  g.fillStyle = night ? '#2c2f33' : '#f8f7f4';
  g.beginPath();
  g.roundRect(BANNER_W * 0.1, 8, BANNER_W * 0.8, BANNER_H * 0.7, 14);
  g.fill();
  g.strokeStyle = night ? '#6b6f75' : '#a9a59d';
  g.lineWidth = 10;
  g.stroke();
  g.restore();
}

/** All gate names of one chunk (up to ATLAS_COLS * ATLAS_ROWS) in a single texture; with `pennant` a plain pennant after them. */
export function bannerAtlas(names: string[], night: boolean, pennant = false): THREE.CanvasTexture {
  const rows = Math.max(1, Math.ceil((names.length + (pennant ? 1 : 0)) / ATLAS_COLS));
  const [c, g] = canvas(BANNER_W * ATLAS_COLS, BANNER_H * rows);
  names.forEach((n, i) => drawBanner(g, (i % ATLAS_COLS) * BANNER_W, Math.floor(i / ATLAS_COLS) * BANNER_H, n, night));
  if (pennant) drawPennant(g, (names.length % ATLAS_COLS) * BANNER_W, Math.floor(names.length / ATLAS_COLS) * BANNER_H, night);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

export function scaffoldTexture(): THREE.CanvasTexture {
  const [c, g] = canvas(128, 128);
  g.clearRect(0, 0, 128, 128);
  // poles at the edges and the middle, two decks and a cross brace, in the blue of work in progress
  g.strokeStyle = '#3b78c4';
  g.lineWidth = 10;
  g.strokeRect(5, 5, 118, 118);
  g.beginPath();
  g.moveTo(64, 0); g.lineTo(64, 128);
  g.stroke();
  g.fillStyle = '#7fa8dc';
  g.fillRect(0, 40, 128, 10);
  g.fillRect(0, 84, 128, 10);
  g.strokeStyle = '#2d62a8';
  g.lineWidth = 6;
  g.beginPath();
  g.moveTo(8, 120); g.lineTo(120, 8);
  g.stroke();
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Paving of the central quarter: plain square slabs with hairline joints, tiling (one tile = 4 m, four slabs). */
export function cobbleTexture(base: number, joint: number): THREE.CanvasTexture {
  const [c, g] = canvas(128, 128);
  const hex = (n: number) => '#' + n.toString(16).padStart(6, '0');
  g.fillStyle = hex(joint);
  g.fillRect(0, 0, 128, 128);
  g.fillStyle = hex(base);
  for (const x of [0, 64]) for (const y of [0, 64]) g.fillRect(x + 1.5, y + 1.5, 61, 61);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

export const BADGE_COLS = 4, BADGE_PX = 64;

/** Square badges with a number each ("12", "9+"...), BADGE_COLS per row, for the banners of shared buildings. */
export function badgeAtlas(labels: string[], night: boolean): THREE.CanvasTexture {
  const rows = Math.max(1, Math.ceil(labels.length / BADGE_COLS));
  const [c, g] = canvas(BADGE_PX * BADGE_COLS, BADGE_PX * rows);
  labels.forEach((text, i) => {
    const x = (i % BADGE_COLS) * BADGE_PX, y = Math.floor(i / BADGE_COLS) * BADGE_PX;
    g.fillStyle = night ? '#5b5f66' : '#4a4d52';
    g.beginPath();
    g.roundRect(x + 3, y + 3, 58, 52, 8);
    g.fill();
    g.strokeStyle = '#ffffff';
    g.lineWidth = 3;
    g.stroke();
    g.fillStyle = '#ffffff';
    g.font = `bold ${text.length > 2 ? 24 : 32}px system-ui, sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(text, x + 32, y + 28);
  });
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
