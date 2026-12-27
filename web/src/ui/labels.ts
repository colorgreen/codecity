// City and estate name labels as a DOM overlay. Level of detail follows the estate tree (district names from far,
// estate names at medium distance, mini-estate names close up) and labels are decluttered so they never overlap.
// A label is clickable: it selects its estate.
import type { Stage } from '../scene/stage';
import type { World } from '../types';
import { GATE_H as WALL_H } from '../scene/levels';
import { areaLabelWanted, areaLevel, labelDepth } from '../logic/areas';
import { plotTop } from '../scene/areas';
import { RESOURCE_INFO } from '../logic/resources';

interface Label {
  el: HTMLElement; x: number; y: number; z: number; prio: number; depth: number; areaId: string | null;
  rect?: { x: number; z: number; w: number; d: number };
}
type Box = { x0: number; y0: number; x1: number; y1: number };

export class LabelOverlay {
  el: HTMLDivElement;
  private labels: Label[] = [];
  onPick: (areaId: string) => void = () => {};
  onPickResource: (id: string) => void = () => {};
  /** area whose label is shown as selected */
  selected: string | null = null;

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
      this.labels.push({ el, x: c.rect.x + c.rect.w / 2, y: WALL_H + 9, z: c.rect.z, prio: 9, depth: -1, areaId: null });
    }
    for (const r of world.resources ?? []) {
      const el = document.createElement('button');
      el.type = 'button';
      el.className = 'lbl res kind-' + r.kind;
      el.textContent = r.name;
      el.title = `${RESOURCE_INFO[r.kind].place}: ${r.name} · kliknij, żeby zaznaczyć`;
      el.addEventListener('click', (e) => { e.stopPropagation(); this.onPickResource(r.id); });
      this.el.append(el);
      // shown like an estate name (depth 1): not at rest over the whole land, where the yard's shape says enough,
      // only once the camera comes closer
      this.labels.push({ el, x: r.x + r.w / 2, y: 9.5, z: r.z + r.d / 2, prio: 6.5, depth: 1, areaId: null, rect: { x: r.x - 10, z: r.z - 10, w: r.w + 20, d: r.d + 20 } });
    }
    for (const a of world.areas) {
      const depth = labelDepth(a);
      const lvl = areaLevel(depth);
      const el = document.createElement('button');
      el.type = 'button';
      el.className = `lbl area lvl-${lvl}${a.central ? ' central' : ''}`;
      el.textContent = a.name;
      el.title = `${a.path || a.name} · kliknij, żeby zaznaczyć`;
      el.addEventListener('click', (e) => { e.stopPropagation(); this.onPick(a.id); });
      this.el.append(el);
      // districts sign at their back (north) edge, estates in their middle (or near the back edge when they hold
      // sub-estates, so the name does not land between the sub-estate signs), mini estates at their front edge
      const nested = world.areas.some((x) => x.parentId === a.id);
      const z = lvl === 'district' ? a.rect.z + 0.6 : lvl === 'estate' ? (nested ? a.rect.z + 1.2 : a.rect.z + a.rect.d / 2) : a.rect.z + a.rect.d - 0.6;
      this.labels.push({ el, x: a.rect.x + a.rect.w / 2, y: plotTop(a.depth) + 0.3, z, prio: 8 - Math.min(3, depth), depth, areaId: a.id, rect: a.rect });
    }
  }

  update(obstacles: Box[] = []): void {
    const placed: Box[] = [];
    // at street level estate names would show through walls: only districts remain
    const low = this.stage.rig.cur.pitch > 1.2;
    const host = this.el.getBoundingClientRect();
    const viewPx = Math.hypot(host.width, host.height);
    const vis = this.labels
      .map((l) => ({ l, p: this.stage.project(l.x, l.y, l.z) }))
      .filter(({ l, p }) => p.visible && (!l.rect || ((!low || l.depth === 0) && areaLabelWanted(l.depth, this.stage.screenSize(l.rect), viewPx))))
      .sort((a, b) => Number(b.l.areaId === this.selected) - Number(a.l.areaId === this.selected) || b.l.prio - a.l.prio || a.p.depth - b.p.depth);
    const shown = new Set<Label>();
    const hits = (box: Box, list: Box[]) => list.some((b) => b.x0 < box.x1 && b.x1 > box.x0 && b.y0 < box.y1 && b.y1 > box.y0);
    for (const { l, p } of vis) {
      const city = l.depth < 0;
      const w = (l.el.textContent?.length ?? 4) * (city ? 9.5 : l.depth === 0 ? 7.6 : 6.6) + 18;
      const hgt = city ? 26 : l.depth === 0 ? 22 : 19;
      let box = { x0: p.sx - w / 2, y0: p.sy - hgt, x1: p.sx + w / 2, y1: p.sy };
      // city names step upwards out of the way of bubbles; estate names just hide
      for (let k = 0; city && k < 4 && hits(box, obstacles); k++) box = { ...box, y0: box.y0 - 22, y1: box.y1 - 22 };
      if (hits(box, placed) || (!city && hits(box, obstacles))) continue;
      placed.push({ x0: box.x0 - 3, y0: box.y0 - 2, x1: box.x1 + 3, y1: box.y1 + 2 });
      shown.add(l);
      l.el.style.transform = `translate(${p.sx.toFixed(1)}px, ${box.y1.toFixed(1)}px)`;
    }
    for (const l of this.labels) {
      l.el.classList.toggle('hidden', !shown.has(l));
      if (l.areaId) l.el.classList.toggle('on', l.areaId === this.selected);
    }
  }

  /** Ids of the estates whose names are visible now (for tests and checks). */
  visibleAreas(): string[] { return this.labels.filter((l) => l.areaId && !l.el.classList.contains('hidden')).map((l) => l.areaId!); }
}
