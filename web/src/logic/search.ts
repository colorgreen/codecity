// Search over buildings, estates, gates, endpoints and data shapes of a world.
import { annexSearchText } from './homestead';
import type { World } from '../types';
import { KIND_INFO, kindSearchText } from './kinds';
import { LEVEL_NAME, areaLevel } from './areas';
import { RESOURCE_INFO } from './resources';

export type HitType = 'building' | 'area' | 'gate' | 'endpoint' | 'shape' | 'resource';
export interface SearchEntry { type: HitType; id: string; label: string; sub: string; text: string }
export interface SearchHit extends SearchEntry { score: number }

const TYPE_LABEL: Record<HitType, string> = {
  building: 'budynek', area: 'osiedle', gate: 'brama', endpoint: 'furtka', shape: 'ładunek', resource: 'zasób',
};
export function typeLabel(t: HitType): string { return TYPE_LABEL[t]; }

export function norm(s: string): string {
  return s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ł/g, 'l');
}

export function buildIndex(world: World): SearchEntry[] {
  const out: SearchEntry[] = [];
  for (const b of world.buildings) {
    // the kind's Polish name and role are searchable too ("kościół", "młyn", "endpointy")
    out.push({ type: 'building', id: b.id, label: b.name, sub: `${KIND_INFO[b.kind]?.name ?? 'dom'} · ${b.path}`, text: norm(`${b.path} ${kindSearchText(b.kind)}${b.annexes?.length ? ' ' + annexSearchText(b) : ''}`) });
  }
  for (const g of world.gates) {
    out.push({ type: 'gate', id: g.id, label: g.name, sub: `${g.endpoints.length} furtek`, text: norm(g.name) });
    for (const e of g.endpoints) {
      out.push({
        type: 'endpoint', id: e.id, label: `${e.method} ${e.path}`, sub: `${g.name} · ${e.function}`,
        text: norm(`${e.method} ${e.path} ${e.function}`),
      });
    }
  }
  const SHAPE: Record<string, string> = { entity: 'encja', schema: 'schemat', type: 'typ' };
  for (const s of world.shapes) {
    out.push({ type: 'shape', id: s.id, label: s.name, sub: `${SHAPE[s.kind] ?? 'ładunek'} · ${s.file}`, text: norm(`${s.name} ${SHAPE[s.kind] ?? ''} ladunek`) });
  }
  for (const r of world.resources ?? []) {
    const place = RESOURCE_INFO[r.kind].place;
    out.push({ type: 'resource', id: r.id, label: r.name, sub: `${place} · ${r.tech ?? r.kind}`, text: norm(`${r.name} ${place} ${r.kind} ${r.tech ?? ''} zasob`) });
  }
  for (const a of world.areas) {
    const lvl = LEVEL_NAME[areaLevel(a.depth)];
    out.push({ type: 'area', id: a.id, label: a.name, sub: `${lvl} · ${a.path || a.name} · ${a.buildings} bud.`, text: norm(`${a.path} ${a.name} ${lvl} osiedle`) });
  }
  return out;
}

function scoreOne(entry: SearchEntry, tokens: string[]): number {
  let score = 0;
  const label = norm(entry.label);
  for (const t of tokens) {
    const inLabel = label.indexOf(t);
    const inText = entry.text.indexOf(t);
    if (inLabel < 0 && inText < 0) return 0;
    if (label === t) score += 100;
    else if (inLabel === 0) score += 60;
    else if (inLabel > 0) score += 35;
    else if (inText >= 0) {
      // reward matches right after a path separator
      const prev = entry.text[inText - 1];
      score += prev === undefined || prev === '/' || prev === ' ' || prev === '_' || prev === '.' ? 20 : 10;
    }
  }
  return score - Math.min(entry.text.length, 80) / 100;
}

export function search(index: SearchEntry[], query: string, limit = 12): SearchHit[] {
  const tokens = norm(query).split(/\s+/).filter(Boolean);
  if (!tokens.length) return [];
  const hits: SearchHit[] = [];
  for (const e of index) {
    const s = scoreOne(e, tokens);
    if (s > 0) hits.push({ ...e, score: s });
  }
  hits.sort((a, b) => b.score - a.score || a.label.localeCompare(b.label));
  return hits.slice(0, limit);
}
