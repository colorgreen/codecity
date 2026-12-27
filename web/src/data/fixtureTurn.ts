// Invented pull requests and their turns for fixture mode.
import type { Change, PrSummary, Step, Turn, TurnEvent } from '../types';
import { idOf } from './fixtureWorld';
import { summarize } from '../logic/turnRules';

const ch = (path: string, status: Change['status'], additions: number | null, deletions: number | null, building = true, shapeIds: string[] = []): Change =>
  ({ path, buildingId: building ? idOf(path) : null, status, additions, deletions, shapeIds });

export const FIXTURE_PRS: PrSummary[] = [
  { id: 'pr-42', number: 42, title: 'Kody rabatowe w koszyku', state: 'open', author: 'ania.k', updatedAt: '2026-12-19T15:20:00Z',
    additions: 435, deletions: 23, files: 12, findings: 9, verdict: 'changes_requested', source: 'friday' },
  { id: 'pr-43', number: 43, title: 'Eksport raportu sprzedaży do CSV', state: 'open', author: 'agent', updatedAt: '2026-12-26T18:40:00Z',
    additions: 212, deletions: 61, files: 5, findings: 0, verdict: null, source: 'friday' },
  { id: 'pr-41', number: 41, title: 'Poprawka formatu ceny w stopce', state: 'open', author: 'tomek.w', updatedAt: '2026-12-18T09:05:00Z',
    additions: 12, deletions: 4, files: 2, findings: 0, verdict: 'approved', source: 'friday' },
];

const STEPS_42: Step[] = [
  { index: 0, title: 'Fundamenty: encja kodu rabatowego', layer: 'data', changes: [
    ch('api/app/cart/models.py', 'modified', 38, 2, false, ['e-DiscountCode']), ch('api/migrations/0007_discount_codes.py', 'added', 41, 0, false)] },
  { index: 1, title: 'Logika: naliczanie rabatu', layer: 'logic', changes: [
    ch('api/app/cart/discounts.py', 'added', 120, 0), ch('api/app/cart/service.py', 'modified', 44, 12)] },
  { index: 2, title: 'Brama: nowa furtka /api/cart/discount', layer: 'api', changes: [
    ch('api/app/cart/router.py', 'modified', 26, 3), ch('api/app/cart/schemas.py', 'modified', 18, 0, false, ['s-DiscountIn', 's-CartOut'])] },
  { index: 3, title: 'Witryna: pole na kod rabatowy', layer: 'ui', changes: [
    ch('web/src/features/cart/DiscountField.tsx', 'added', 64, 0), ch('web/src/features/cart/CartPage.tsx', 'modified', 22, 5),
    ch('web/src/features/cart/cartApi.ts', 'modified', 9, 1), ch('web/src/shared/api/types.ts', 'modified', 4, 0, false, ['t-CartView'])] },
  { index: 4, title: 'Testy i dokumentacja', layer: 'tests', changes: [
    ch('api/tests/test_discounts.py', 'added', 88, 0, false), ch('CHANGELOG.md', 'modified', 3, 0, false)] },
];

const ev = (e: Partial<TurnEvent> & Pick<TurnEvent, 'id' | 'kind' | 'severity' | 'title' | 'file'>): TurnEvent => ({
  source: 'review', detail: '', fix: '', line: null, buildingId: e.file ? idOf(e.file) : null, shapeIds: [],
  cityId: e.file.startsWith('web/') ? 'c-web' : e.file.startsWith('api/') ? 'c-api' : null, verdict: 'confirmed', evidence: null, ...e,
});

const EVENTS_42: TurnEvent[] = [
  ev({ id: 'ev-1', kind: 'bug', severity: 'bad', title: 'Rabat naliczany dwa razy przy zmianie ilości', file: 'api/app/cart/service.py', line: 88,
    detail: 'update_qty wywołuje apply_discount na sumie, która już zawiera rabat.',
    fix: 'Licz rabat tylko w recalculate_totals, a w update_qty zostaw samą zmianę ilości.',
    evidence: 'service.py:88 i service.py:131 wołają apply_discount na tej samej sumie.' }),
  ev({ id: 'ev-2', kind: 'security', severity: 'bad', title: 'Kod rabatowy można zgadywać bez limitu prób', file: 'api/app/cart/router.py', line: 85,
    detail: 'apply_discount_code nie ma limitu zapytań; kody mają 6 znaków.',
    fix: 'Dodaj limit prób na użytkownika i IP (np. 5 na 10 minut).', evidence: 'Brak dekoratora limitu przy POST /api/cart/discount.' }),
  ev({ id: 'ev-3', source: 'smell', kind: 'smell', severity: 'warn', title: 'apply_discount: złożoność 14 (limit 10)', file: 'api/app/cart/discounts.py', line: 31,
    detail: 'Sześć zagnieżdżonych warunków na typ i ważność kodu.', fix: 'Wydziel walidację kodu do osobnej funkcji.', verdict: null }),
  ev({ id: 'ev-4', source: 'codemap', kind: 'architecture', severity: 'warn', title: 'Komora celna zapisuje DiscountCode z pominięciem serwisu', file: 'api/app/cart/router.py', line: 12,
    detail: 'Router zmniejsza uses_left bezpośrednio na encji.', fix: 'Przenieś zużycie kodu do cart/service.py.', verdict: 'unclear',
    evidence: 'Import DiscountCode w router.py:12.' }),
  ev({ id: 'ev-5', kind: 'tests', severity: 'info', title: 'Brak testu na wygasły kod', file: 'api/app/cart/discounts.py', line: 54,
    detail: 'Testy sprawdzają tylko kody ważne.', fix: 'Dodaj przypadek valid_until w przeszłości.', verdict: 'unclear' }),
  ev({ id: 'ev-6', kind: 'bug', severity: 'warn', title: 'Możliwe dzielenie przez zero przy pustym koszyku', file: 'web/src/features/cart/CartPage.tsx', line: 47,
    detail: 'Procent rabatu liczony z sumy koszyka.', fix: 'Sprawdź, czy suma jest większa od zera.', verdict: 'refuted',
    evidence: 'Linia 44 zwraca wcześniej, gdy koszyk jest pusty.' }),
  ev({ id: 'ev-7', kind: 'docs', severity: 'info', title: 'CHANGELOG nie opisuje pola discountCode', file: 'CHANGELOG.md', line: 1,
    detail: 'Nowe pole w odpowiedzi koszyka nie jest opisane.', fix: 'Dopisz wpis w sekcji „Dodane”.', buildingId: null, cityId: null }),
  ev({ id: 'ev-9', kind: 'bug', severity: 'warn', title: 'uses_left może spaść poniżej zera', file: 'api/app/cart/models.py', line: 41,
    buildingId: null, shapeIds: ['e-DiscountCode'], detail: 'Kolumna uses_left nie ma ograniczenia CHECK, a dwa równoczesne zamówienia zużywają ten sam kod.',
    fix: 'Dodaj CheckConstraint(uses_left >= 0) i zmniejszaj licznik w jednym UPDATE z warunkiem.', evidence: 'models.py:41 deklaruje uses_left jako zwykły Integer.' }),
  ev({ id: 'ev-8', kind: 'bug', severity: 'warn', title: 'Przycisk nie jest blokowany podczas wysyłki kodu', file: 'web/src/features/cart/DiscountField.tsx', line: 23,
    detail: 'Podwójne kliknięcie wysyła dwa zapytania.', fix: 'Ustaw disabled na czas zapytania.' }),
];

const STEPS_41: Step[] = [
  { index: 0, title: 'Format ceny', layer: 'ui', changes: [ch('web/src/shared/format.ts', 'modified', 8, 3)] },
  { index: 1, title: 'Stopka', layer: 'ui', changes: [ch('web/src/layouts/Footer.tsx', 'modified', 4, 1)] },
];

const STEPS_43: Step[] = [
  { index: 0, title: 'Logika: zapytanie raportu', layer: 'logic', changes: [
    ch('api/app/orders/reports/daily.py', 'modified', 48, 20), ch('api/app/orders/service.py', 'modified', 31, 17)] },
  { index: 1, title: 'Eksport CSV', layer: 'logic', changes: [
    ch('api/app/orders/reports/exports.py', 'modified', 96, 18), ch('api/app/orders/reports/ledger_sync.py', 'modified', 22, 6)] },
  { index: 2, title: 'Brama: pobieranie pliku', layer: 'api', changes: [ch('api/app/orders/router.py', 'modified', 15, 0)] },
];

export function fixtureTurn(prId: string): Turn | null {
  const pr = FIXTURE_PRS.find((p) => p.id === prId);
  if (!pr) return null;
  const is42 = prId === 'pr-42';
  const base: Turn = {
    pr: { ...pr, headSha: is42 ? 'a42d15c0' : prId === 'pr-43' ? 'c43e1a7e' : 'b41f00te', baseRef: 'main' },
    review: is42 ? { id: 'rv-42', createdAt: '2026-12-19T16:00:00Z', verdict: 'changes_requested',
      summary: 'Dwa błędy do poprawy przed scaleniem, reszta drobna.', headSha: 'a42d15c0' } : null,
    steps: is42 ? STEPS_42 : prId === 'pr-43' ? STEPS_43 : STEPS_41,
    events: is42 ? EVENTS_42 : [],
    budget: { crews: 3, avgFixupUsd: is42 ? 0.42 : null },
    decisions: {}, phase: 'build', summary: { fixed: 0, deferred: 0, accepted: 0, open: 0, crewsUsed: 0 },
  };
  return { ...base, summary: summarize(base) };
}
