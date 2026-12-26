// City and district name labels as a DOM overlay, decluttered so they never overlap.
import type { Stage } from '../scene/stage';
import type { World } from '../types';
import { WALL_H } from '../scene/cities';

interface Label { el: HTMLDivElement; x: number; y: number; z: number; prio: number; rect?: { x: number; z: number; w: number; d: number }; minPx: number }

export class LabelOverlay {
  el: HTMLDivElement;
  private labels: Label[] = [];

  constructor(host: HTMLElement, private stage: Stage) {
    this.el = document.createElement('div');
    this.el.className = 'labels';
    host.append(this.el);
  }

  set(world: World): void {
    this.el.replaceChildren();
    this.labels = [];
    for (const c of world.cities) {
      const el = document.createElement('div');
      el.className = 'lbl city role-' + c.role;
      el.textContent = c.name;
      this.el.append(el);
      this.labels.push({ el, x: c.rect.x + c.rect.w / 2, y: WALL_H + 9, z: c.rect.z, prio: 2, minPx: 0 });
    }
    for (const d of world.districts) {
      const el = document.createElement('div');
      el.className = 'lbl district';
      el.textContent = d.name;
      this.el.append(el);
      this.labels.push({ el, x: d.rect.x + d.rect.w / 2, y: 0.5, z: d.rect.z + d.rect.d - 1.2, prio: 1, rect: d.rect, minPx: 110 });
    }
  }

  update(obstacles: { x0: number; y0: number; x1: number; y1: number }[] = []): void {
    const placed: { x0: number; y0: number; x1: number; y1: number }[] = [];
    // at street level district names would show through walls: hide them
    const low = this.stage.rig.cur.pitch > 1.2;
    const vis = this.labels
      .map((l) => ({ l, p: this.stage.project(l.x, l.y, l.z) }))
      .filter(({ l, p }) => p.visible && (!l.rect || (!low && this.stage.screenSize(l.rect) >= l.minPx)))
      .sort((a, b) => b.l.prio - a.l.prio || a.p.depth - b.p.depth);
    const shown = new Set<Label>();
    for (const { l, p } of vis) {
      const w = (l.el.textContent?.length ?? 4) * (l.prio === 2 ? 9.5 : 7) + 18;
      const hgt = l.prio === 2 ? 26 : 20;
      const hits = (box: { x0: number; y0: number; x1: number; y1: number }, list: typeof placed) =>
        list.some((b) => b.x0 < box.x1 && b.x1 > box.x0 && b.y0 < box.y1 && b.y1 > box.y0);
      let box = { x0: p.sx - w / 2, y0: p.sy - hgt, x1: p.sx + w / 2, y1: p.sy };
      // city names step upwards out of the way of bubbles; district names just hide
      for (let k = 0; l.prio === 2 && k < 4 && hits(box, obstacles); k++) box = { ...box, y0: box.y0 - 22, y1: box.y1 - 22 };
      if (hits(box, placed) || (l.prio === 1 && hits(box, obstacles))) continue;
      placed.push(box);
      shown.add(l);
      l.el.style.transform = `translate(${p.sx.toFixed(1)}px, ${box.y1.toFixed(1)}px)`;
    }
    for (const l of this.labels) l.el.classList.toggle('hidden', !shown.has(l));
  }
}
