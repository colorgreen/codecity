// What the scene shows for an open use case ("Procesy"): its roads lit in order, a cart on each leg (only on the current
// leg when a stop is chosen), its stops ringed and numbered, the rest of the town dimmed. Called from sceneSync.
import type { App } from './app';
import type { Traffic } from '../scene/carts';
import type { Sign } from '../ui/signs';
import type { XZ } from '../logic/network';
import { TILE_H } from '../scene/levels';
import { stopNumbers, type UseCase, type UseCaseStep } from '../logic/usecases';

const C = { stop: 0x22c3c3, current: 0xffd21f, write: 0xff7a1a, read: 0x2f8fff, http: 0x8f6fe0, call: 0x22c3c3, external: 0xd9822a };

export interface UseCaseDraw {
  /** building indices that stay in colour */
  focus: Set<number>;
  /** building id -> ring colour */
  rings: Map<string, number>;
  segs: string[];
  lines: XZ[][];
  lanes: Traffic[];
}

export function stepColor(s: UseCaseStep): number {
  return s.kind === 'write' ? C.write : s.kind === 'read' ? C.read : s.kind === 'http' ? C.http : s.kind === 'external' ? C.external : C.call;
}

/** The drawing of the open use case, or null when none is shown. */
export function useCaseScene(app: App): UseCaseDraw | null {
  const u = app.usecases?.shown;
  if (!u || !app.idx) return null;
  const idx = app.idx, cur = app.usecases.stop;
  const focus = new Set<number>(), rings = new Map<string, number>();
  for (const id of u.buildings) { const i = idx.bIndex.get(id); if (i !== undefined) { focus.add(i); rings.set(id, C.stop); } }
  const step = cur >= 0 ? u.steps[cur] : null;
  if (step?.buildingId) rings.set(step.buildingId, C.current);
  const segs: string[] = [], lines: XZ[][] = [];
  for (const s of u.steps) {
    if (s.segments.length) segs.push(...s.segments);
    else if (s.points.length >= 2) lines.push(s.points);
  }
  const lanes: Traffic[] = [];
  for (const s of u.steps) {
    if (s.points.length < 2 || (step && s !== step)) continue;
    lanes.push({ owner: { type: 'usecase', id: `${u.id}:${s.index}` }, points: s.points, out: null, back: null, carts: 1,
      oneWay: true, tint: stepColor(s) });
  }
  return { focus, rings, segs: [...new Set(segs)], lines, lanes };
}

/** Numbered stops on their buildings and resources ("1", "2, 5"); a click opens the building's card. */
export function useCaseSigns(app: App): Sign[] {
  const u: UseCase | null = app.usecases?.shown ?? null;
  if (!u || !app.idx || !app.world) return [];
  const idx = app.idx, out: Sign[] = [], cur = app.usecases.stop;
  for (const [at, nums] of stopNumbers(u)) {
    const b = idx.building(at), r = b ? undefined : app.world.resources.find((x) => x.id === at);
    const box = b ?? r;
    if (!box) continue;
    const text = nums.length > 4 ? `${nums.slice(0, 3).join(', ')}…` : nums.join(', ');
    const on = cur >= 0 && nums.includes(cur + 1);
    out.push({ id: 'uc:' + at, x: box.x + box.w / 2, y: TILE_H + 2.2, z: box.z + box.d / 2, kind: 'uc-stop' + (on ? ' on' : ''), icon: '',
      text, priority: on ? 3 : 2, title: `${b ? b.name : r!.name}: przystanek ${nums.join(', ')}`,
      onPick: () => app.usecases.goTo(nums[0] - 1, true) });
  }
  return out;
}
