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
  g.fillStyle = night ? '#7a2c22' : '#a8382a';
  g.beginPath();
  g.moveTo(0, 0); g.lineTo(w, 0); g.lineTo(w, hgt - 22); g.lineTo(w / 2, hgt); g.lineTo(0, hgt - 22); g.closePath();
  g.fill();
  g.strokeStyle = '#e8c46a';
  g.lineWidth = 5;
  g.strokeRect(7, 7, w - 14, hgt - 36);
  g.fillStyle = '#fff6dc';
  let size = 54;
  g.font = `bold ${size}px system-ui, sans-serif`;
  while (g.measureText(text).width > w - 40 && size > 20) { size -= 2; g.font = `bold ${size}px system-ui, sans-serif`; }
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, w / 2, (hgt - 22) / 2 + 2);
  g.restore();
}

/** A plain pennant without a name (gates too small on screen for their banner to read). */
function drawPennant(g: CanvasRenderingContext2D, x: number, y: number, night: boolean): void {
  g.save();
  g.translate(x, y);
  g.fillStyle = night ? '#7a2c22' : '#a8382a';
  g.beginPath();
  g.moveTo(BANNER_W * 0.08, 6); g.lineTo(BANNER_W * 0.92, 6); g.lineTo(BANNER_W * 0.92, BANNER_H * 0.62); g.lineTo(BANNER_W / 2, BANNER_H - 4); g.lineTo(BANNER_W * 0.08, BANNER_H * 0.62);
  g.closePath();
  g.fill();
  g.strokeStyle = '#e8c46a';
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
  // poles at the edges and the middle, two plank decks and a cross brace, in bright timber orange
  g.strokeStyle = '#f0a02a';
  g.lineWidth = 10;
  g.strokeRect(5, 5, 118, 118);
  g.beginPath();
  g.moveTo(64, 0); g.lineTo(64, 128);
  g.stroke();
  g.fillStyle = '#ffc04a';
  g.fillRect(0, 40, 128, 10);
  g.fillRect(0, 84, 128, 10);
  g.strokeStyle = '#d9822a';
  g.lineWidth = 6;
  g.beginPath();
  g.moveTo(8, 120); g.lineTo(120, 8);
  g.stroke();
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Cobblestone paving of the central quarter, tiling (one tile = 4 m). */
export function cobbleTexture(base: number, joint: number): THREE.CanvasTexture {
  const [c, g] = canvas(128, 128);
  const hex = (n: number) => '#' + n.toString(16).padStart(6, '0');
  g.fillStyle = hex(joint);
  g.fillRect(0, 0, 128, 128);
  const col = new THREE.Color(base);
  for (let row = 0; row < 8; row++) {
    for (let k = -1; k < 5; k++) {
      const x = k * 32 + (row % 2) * 16, y = row * 16;
      const t = ((row * 7 + k * 13) % 5) / 5;
      g.fillStyle = '#' + col.clone().offsetHSL(0, 0, (t - 0.5) * 0.06).getHexString();
      g.beginPath();
      g.roundRect(x + 1.5, y + 1.5, 29, 13, 3);
      g.fill();
    }
  }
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
    g.fillStyle = night ? '#b5641d' : '#d9822a';
    g.beginPath();
    g.moveTo(x + 2, y + 2); g.lineTo(x + 62, y + 2); g.lineTo(x + 62, y + 50); g.lineTo(x + 32, y + 62); g.lineTo(x + 2, y + 50); g.closePath();
    g.fill();
    g.strokeStyle = '#fff3d6';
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
