// Invented orders of the fixture project: every section of "Zlecenia", through the same parser as the server's answer.
import type { Area, Building } from '../types';
import { normalizeOrders, type OrderList } from '../logic/orders';

export function fixtureOrders(buildings: readonly Pick<Building, 'id' | 'path'>[], areas: readonly Pick<Area, 'id' | 'path'>[]): OrderList {
  const gh = (kind: string, number: number) => ({ number, url: `https://example.invalid/kramik/${kind}/${number}` });
  const at = (i: number) => {
    const b = buildings[(i * 7) % Math.max(1, buildings.length)];
    return { path: b?.path ?? null, buildingIds: b ? [b.id] : [] };
  };
  const row = (id: string, day: number, phase: string, status: string, unseen: boolean, more: object) => {
    const updatedAt = `2026-12-${day}T10:00:00Z`;
    return { id, kind: id.split('-')[0], title: id, phase, status, unseen, updatedAt, requestedAt: updatedAt, state: `${phase}@${updatedAt}`, ...more };
  };
  return normalizeOrders({ available: true, items: buildings.length ? [
    row('assessment-1', 12, 'ready', 'attention', true, at(1)),
    row('issue-2', 11, 'pr', 'attention', true, { ...at(2), title: 'Refaktor: podziel walidację koszyka', issue: gh('issues', 51), pr: gh('pull', 52) }),
    row('issue-3', 10, 'failed', 'attention', true, { ...at(3), title: 'Refaktor: rozerwij cykl', detail: 'Testy nie przeszły po trzech próbach.', issue: gh('issues', 53) }),
    row('issue-4', 12, 'running', 'active', false, { ...at(4), title: 'Refaktor: wydziel rabaty', issue: gh('issues', 54) }),
    row('assessment-5', 12, 'queued', 'active', false, { path: areas[0]?.path ?? null, areaId: areas[0]?.id ?? null, buildingIds: [] }),
    row('issue-6', 9, 'merged', 'finished', false, { ...at(5), title: 'Refaktor: uprość wysyłkę', issue: gh('issues', 47), pr: gh('pull', 48) })] : [] });
}
