import { describe, expect, it } from 'vitest';
import { actorText, condText, groupUseCases, matchesUseCase, normalizeUseCase, normalizeUseCases, readUcParam, resourceUse, stepText, stopNumbers, triggerText, useCaseFacts, type UseCase } from '../src/logic/usecases';
import { actorPlace } from '../src/app/usecaseScene';
import type { App } from '../src/app/app';
import { readUrl, urlQuery } from '../src/app/state';

const step = (index: number, kind: string, extra: Record<string, unknown> = {}) => ({
  index, kind, buildingId: 'b' + index, path: `app/f${index}.py`, function: 'fn' + index, line: index + 1, call: 'x', cond: null, depth: index, ...extra,
});
const uc = (id: string, kind: string, name: string, extra: Record<string, unknown> = {}): UseCase => normalizeUseCase({
  id, kind, name, entry: { path: 'web/src/pages/Orders.tsx', line: 3, label: name, function: 'OrdersPage' },
  steps: [step(0, 'call'), step(1, 'http')], buildings: ['b0', 'b1'], areas: ['a1'], resources: [], crosses: { bridges: [], gates: [] },
  length: 2, truncated: false, confidence: 'exact', ...extra,
})!;

describe('use case list', () => {
  const list = [
    uc('uc-1', 'screen', 'Otwarcie ekranu Orders'), uc('uc-2', 'action', '„Zapisz” na ekranie Orders'),
    uc('uc-3', 'endpoint', 'POST /api/orders'), uc('uc-4', 'webhook', 'Webhook POST /api/hook'),
    uc('uc-5', 'job', 'Zadanie nightly'), uc('uc-6', 'worker', 'Wątek loop'), uc('uc-7', 'cli', 'Polecenie sync'),
  ];
  it('groups by kind in a fixed order and drops empty groups', () => {
    const g = groupUseCases(list);
    expect(g.map((x) => [x.label, x.items.map((u) => u.id)])).toEqual([
      ['Ekrany i akcje', ['uc-1', 'uc-2']], ['API', ['uc-3', 'uc-4']],
      ['Zadania w tle i harmonogram', ['uc-5', 'uc-6']], ['Polecenia (CLI)', ['uc-7']],
    ]);
    expect(groupUseCases(list.slice(0, 2)).map((x) => x.key)).toEqual(['ui']);
  });
  it('searches every word, without Polish diacritics, in the name, file and function', () => {
    expect(groupUseCases(list, 'watek').flatMap((g) => g.items.map((u) => u.id))).toEqual(['uc-6']);
    expect(matchesUseCase(list[1], 'zapisz orders')).toBe(true);
    expect(matchesUseCase(list[1], 'OrdersPage')).toBe(true);
    expect(matchesUseCase(list[1], 'zapisz faktury')).toBe(false);
    expect(groupUseCases(list, 'nic-takiego')).toEqual([]);
  });
  it('says stops, estates and resources with Polish plurals', () => {
    expect(useCaseFacts(list[0])).toBe('2 przystanki · 1 osiedle');
    expect(useCaseFacts(uc('x', 'cli', 'c', { length: 5, areas: ['a', 'b'], resources: ['r'] }))).toBe('5 przystanków · 2 osiedla · 1 zasób');
  });
  it('normalises a list defensively', () => {
    expect(normalizeUseCases([{ id: 'uc-1', name: 'A', kind: 'weird', steps: [{ kind: 'nope' }] }, null, { id: 3 }])).toMatchObject([
      { id: 'uc-1', kind: 'endpoint', length: 1, steps: [{ kind: 'call', cond: null, points: [], segments: [] }] }]);
    expect(normalizeUseCases('x')).toEqual([]);
  });
});

describe('use case steps', () => {
  const names = { resource: (id: string) => ({ 'res-db': 'Baza danych', 'res-ksef': 'KSeF' } as Record<string, string>)[id], shape: (id: string) => ({ 'sh-inv': 'Invoice' } as Record<string, string>)[id] };
  const s = (kind: string, extra: Record<string, unknown> = {}) => normalizeUseCase({ id: 'u', name: 'n', steps: [step(0, 'call'), step(1, kind, extra)] })!.steps[1];
  it('reads as short Polish', () => {
    expect(stepText(s('call'), names)).toBe('wywołuje fn1');
    expect(stepText(s('http', { call: 'POST /api/x' }), names)).toBe('wysyła POST /api/x, obsługuje fn1');
    expect(stepText(s('http', { call: 'POST /api/x', gateId: 'g1' }), { ...names, gate: () => 'orders /api/orders' })).toBe('wysyła POST /api/x przez bramę orders, obsługuje fn1');
    expect(stepText(s('write', { resourceId: 'res-db', shapes: ['sh-inv'] }), names)).toBe('zapisuje Invoice (Baza danych)');
    expect(stepText(s('read', { resourceId: 'res-db' }), names)).toBe('czyta dane: Baza danych');
    expect(stepText(s('external', { resourceId: 'res-ksef' }), names)).toBe('wysyła do KSeF');
    expect(stepText(s('external'), names)).toBe('wysyła do systemu zewnętrznego');
  });
  it('shows the entry step as the server wrote it', () => {
    const u = normalizeUseCase({ id: 'u', name: 'n', steps: [step(0, 'call', { call: 'onClick na <button> „Zapisz”' })] })!;
    expect(stepText(u.steps[0])).toBe('onClick na <button> „Zapisz”');
  });
  it('marks conditional steps', () => {
    expect(condText(s('call', { cond: 'alt' }))).toBe('warunkowo');
    expect(condText(s('call', { cond: 'loop' }))).toBe('w pętli');
    expect(condText(s('call'))).toBeNull();
  });
  it('numbers the stops per place; data steps stand at the resource', () => {
    const u = normalizeUseCase({ id: 'u', name: 'n', steps: [step(0, 'call', { buildingId: 'b1' }), step(1, 'call', { buildingId: 'b2' }),
      step(2, 'write', { buildingId: 'b2', resourceId: 'res-db' }), step(3, 'call', { buildingId: 'b1' })] })!;
    expect([...stopNumbers(u)]).toEqual([['b1', [1, 4]], ['b2', [2]], ['res-db', [3]]]);
  });
});

describe('use case actor', () => {
  const action = normalizeUseCase({
    id: 'uc-a', kind: 'action', name: 'Administrator klika „Zapisz kryterium” na ekranie Limits',
    actor: { kind: 'admin', label: 'Administrator', reason: 'POST /api/admin/limits wymaga require_admin', guess: true },
    entry: { path: 'web/src/pages/Limits.tsx', line: 9, label: 'Zapisz kryterium', function: 'LimitsPage',
      trigger: { event: 'onSubmit', element: 'form', label: 'Zapisz kryterium', handler: 'submit', verb: 'klika' } },
    steps: [step(0, 'call', { buildingId: 'b0' }), step(1, 'http', { call: 'POST /api/admin/limits', buildingId: 'b1' }),
      step(2, 'write', { buildingId: 'b1', resourceId: 'res-db' }), step(3, 'read', { buildingId: 'b1', resourceId: 'res-db' }),
      step(4, 'read', { buildingId: 'b1', resourceId: 'res-files' }), step(5, 'external', { buildingId: 'b1', resourceId: 'res-ksef' })],
  })!;
  it('keeps the guessed actor and the trigger, defaults by kind for an older server', () => {
    expect(action.actor).toEqual({ kind: 'admin', label: 'Administrator', reason: 'POST /api/admin/limits wymaga require_admin', guess: true });
    expect(action.entry.trigger?.handler).toBe('submit');
    expect(normalizeUseCase({ id: 'u', name: 'n', kind: 'job' })!.actor).toEqual({ kind: 'clock', label: 'Zegar (harmonogram)', reason: '', guess: true });
    expect(normalizeUseCase({ id: 'u', name: 'n', kind: 'screen', actor: { kind: 'alien' } })!.actor.kind).toBe('person');
  });
  it('says who, marked as a guess, and what the user does', () => {
    expect(actorText(action.actor)).toBe('Administrator, zgadnięty: POST /api/admin/limits wymaga require_admin');
    expect(triggerText(action.entry.trigger!)).toBe('klika „Zapisz kryterium”, uruchamia submit');
    expect(triggerText({ event: 'onClick', element: 'Button', label: null, handler: 'funkcja w miejscu', verb: 'klika' })).toBe('klika <Button>');
    expect(stepText(action.steps[0], {}, action)).toBe('Administrator klika „Zapisz kryterium”, uruchamia submit');
    const api = normalizeUseCase({ id: 'u', name: 'n', kind: 'webhook', actor: { kind: 'webhook', label: 'GitHub', reason: 'x', guess: true },
      steps: [step(0, 'http', { call: 'POST /hooks/github' })] })!;
    expect(stepText(api.steps[0], {}, api)).toBe('GitHub wysyła POST /hooks/github');
    expect(matchesUseCase(api, 'github')).toBe(true);
  });
  it('tells reads from writes at each resource', () => {
    expect([...resourceUse(action)]).toEqual([['res-db', 'odczyt i zapis'], ['res-files', 'odczyt'], ['res-ksef', null]]);
  });
  it('stands the actor beside the first building, an outside caller at the start of its road', () => {
    const b = (id: string, x: number) => ({ id, x, z: 0, w: 4, d: 4 });
    const fake = (extra = {}) => ({ idx: { building: (id: string) => ({ b0: b('b0', 0), b1: b('b1', 20) } as Record<string, unknown>)[id] },
      world: { gates: [{ id: 'g1', x: 7, z: 8 }] }, ...extra }) as unknown as App;
    expect(actorPlace(fake(), action)).toEqual([-2.5, 2]);
    const ext = normalizeUseCase({ id: 'u', name: 'n', kind: 'endpoint', actor: { kind: 'system', label: 'System zewnętrzny', reason: '', guess: true },
      steps: [step(0, 'http', { buildingId: 'b1', gateId: 'g1' })] })!;
    expect(actorPlace(fake(), ext)).toEqual([7, 8]);
    ext.steps[0].points = [[1, 2], [3, 4]];
    expect(actorPlace(fake(), ext)).toEqual([1, 2]);
  });
});

describe('uc= in the URL', () => {
  it('round-trips with the rest of the state', () => {
    const s = readUrl('?project=demo&uc=uc-0a1b2c3d4e&mode=ruch');
    expect(s.uc).toBe('uc-0a1b2c3d4e');
    expect(urlQuery(s)).toContain('uc=uc-0a1b2c3d4e');
    expect(readUrl('?' + urlQuery(s))).toEqual(s);
    expect(urlQuery({ ...s, uc: null })).not.toContain('uc=');
  });
  it('ignores values the server does not make', () => {
    expect(readUcParam('?uc=<script>')).toBeNull();
    expect(readUcParam('?uc=b-1')).toBeNull();
    expect(readUcParam('')).toBeNull();
  });
});
