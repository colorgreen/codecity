// Invented pull requests and their turns for fixture mode.
import { EMPTY_PLAN, UNAVAILABLE_PLAN, coloursPlan } from './fixturePlan';
import type { Change, ChangeSite, PrSummary, Rect, Step, Turn, TurnEvent, World } from '../types';
import { idOf, kindOf, sizeClassOf } from './fixtureWorld';
import { rectGap } from '../logic/coast';
import { summarize } from '../logic/turnRules';

const ch = (path: string, status: Change['status'], additions: number | null, deletions: number | null, building = true, shapeIds: string[] = []): Change =>
  ({ path, buildingId: building ? idOf(path) : null, status, additions, deletions, shapeIds, from: null, site: null, annex: null });

/** The sample turn that shows every change colour (modified, added, deleted, renamed), ghosts and a rename arrow. */
export const COLOURS_PR = 'pr-kolory';

export const FIXTURE_PRS: PrSummary[] = [
  { id: 'pr-superadmin', number: null, title: 'Propozycja: panel superadmina za murem', state: 'open', author: 'agent', updatedAt: '2026-12-27T08:45:00Z',
    additions: 53, deletions: 8, files: 5, findings: 0, verdict: null, source: 'scenario', outcome: null, costUsd: null, fixups: 0, observations: 0 },
  { id: COLOURS_PR, number: 44, title: 'Przykład: kolory zmian', state: 'open', author: 'agent', updatedAt: '2026-12-27T08:30:00Z',
    additions: 318, deletions: 142, files: 10, findings: 0, verdict: null, source: 'friday', outcome: 'clean', costUsd: 1.74, fixups: 0, observations: 0 },
  { id: 'pr-42', number: 42, title: 'Kody rabatowe w koszyku', state: 'open', author: 'ania.k', updatedAt: '2026-12-19T15:20:00Z',
    additions: 435, deletions: 23, files: 12, findings: 9, verdict: 'changes_requested', source: 'friday', outcome: 'rework', costUsd: 4.86, fixups: 1, observations: 2 },
  { id: 'pr-43', number: 43, title: 'Eksport raportu sprzedaży do CSV', state: 'open', author: 'agent', updatedAt: '2026-12-26T18:40:00Z',
    additions: 212, deletions: 61, files: 5, findings: 0, verdict: null, source: 'friday', outcome: 'trouble', costUsd: 3.92, fixups: 3, observations: 3 },
  { id: 'pr-41', number: 41, title: 'Poprawka formatu ceny w stopce', state: 'open', author: 'tomek.w', updatedAt: '2026-12-18T09:05:00Z',
    additions: 12, deletions: 4, files: 2, findings: 0, verdict: 'approved', source: 'friday', outcome: 'clean', costUsd: 0.38, fixups: 0, observations: 0 },
  ...([
    ['pr-40', 40, 'Filtry na liście zamówień', 'clean', 1.0, 0, 0, '2026-12-16T11:00:00Z'],
    ['pr-39', 39, 'Walidacja adresu w kasie', 'trouble', 2.9, 2, 1, '2026-12-12T14:30:00Z'],
    ['pr-38', 38, 'Zwroty płatności częściowe', 'rework', 3.4, 2, 1, '2026-12-09T10:10:00Z'],
    ['pr-37', 37, 'Nowy komponent tabeli', 'clean', 1.2, 0, 0, '2026-12-05T09:00:00Z'],
    ['pr-36', 36, 'Wygasanie koszyka po 7 dniach', 'rework', 2.2, 2, 0, '2026-12-02T16:45:00Z'],
    ['pr-35', 35, 'Faktury PDF do zamówień', 'trouble', 5.6, 3, 2, '2026-11-26T12:00:00Z'],
  ] as const).map(([id, number, title, outcome, costUsd, fixups, observations, updatedAt]): PrSummary => ({
    id, number, title, state: 'merged', author: 'agent', updatedAt, additions: 40 + number * 3, deletions: number, files: 3 + (number % 4), findings: number % 3,
    verdict: 'take', source: 'friday', outcome, costUsd, fixups, observations,
  })),
];

/** Changed files of the older (merged) fixture PRs, one step each. */
const PATHS: Record<string, string[]> = {
  'pr-40': ['web/src/features/orders/list/OrderFilters.tsx', 'web/src/features/orders/list/useOrderFilters.ts', 'web/src/features/orders/list/OrdersPage.tsx'],
  'pr-39': ['web/src/features/checkout/AddressForm.tsx', 'web/src/features/checkout/CheckoutPage.tsx', 'web/src/shared/format.ts'],
  'pr-38': ['api/app/payments/refunds.py', 'api/app/payments/ledger.py', 'api/app/orders/service.py', 'api/app/orders/returns.py'],
  'pr-37': ['web/src/shared/ui/table/DataTable.tsx', 'web/src/shared/ui/table/TableHeader.tsx', 'web/src/shared/ui/table/Pager.tsx'],
  'pr-36': ['api/app/cart/expiry.py', 'api/app/cart/service.py', 'api/app/core/scheduler.py'],
  'pr-35': ['api/app/orders/invoices.py', 'api/app/orders/service.py', 'api/app/orders/router.py', 'api/app/core/config.py'],
};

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
    { ...ch('api/tests/test_discounts.py', 'added', 88, 0), buildingId: idOf('api/app/cart/discounts.py'), annex: 'tests' }, ch('CHANGELOG.md', 'modified', 3, 0, false)] },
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

const obs = (e: Partial<TurnEvent> & Pick<TurnEvent, 'id' | 'kind' | 'severity' | 'title' | 'detail' | 'file'>): TurnEvent =>
  ev({ source: 'agent', fix: '', verdict: null, ...e });

/** How the agents worked on the fixture PRs (observations: no decision). */
const OBSERVATIONS: Record<string, TurnEvent[]> = {
  'pr-42': [
    obs({ id: 'ob-42-1', kind: 'lookalike', severity: 'warn', title: 'Nowy plik discounts.py przypomina istniejący', file: 'api/app/cart/discounts.py',
      detail: 'Agent dodał api/app/cart/discounts.py, a w osiedlu payments stoi już serwis o podobnej roli (refunds.py liczy rabaty przy zwrotach). Dwa miejsca liczenia rabatu.',
      evidence: 'api/app/cart/discounts.py, api/app/payments/refunds.py' }),
    obs({ id: 'ob-42-2', kind: 'costly', severity: 'info', title: 'Drogi PR: 1,1 centa na zmienioną linię', file: '', buildingId: null, cityId: null,
      detail: 'Koszt 4,86 USD przy 458 zmienionych liniach to 90. percentyl projektu z ostatnich 90 dni.', evidence: 'model_runs: 6 przebiegów' }),
  ],
  'pr-43': [
    obs({ id: 'ob-43-1', kind: 'given-back', severity: 'bad', title: 'Agent oddał 1 plik, którego nie wolno było zmieniać', file: 'api/app/core/config.py',
      detail: 'Agent zmienił api/app/core/config.py spoza swojego zakresu (dopisał ścieżkę eksportu) i musiał go oddać.', evidence: 'api/app/core/config.py' }),
    obs({ id: 'ob-43-2', kind: 'rework', severity: 'warn', title: 'Agenci poprawiali ten PR 3 razy', file: '', buildingId: null, cityId: null,
      detail: '3 poprawki i 1 nieudane zadanie (próg: 3 poprawki albo 2 nieudane zadania). CI nadal czerwone.', evidence: 'fixups: 3, failed work: 1' }),
    obs({ id: 'ob-43-3', kind: 'flagged-flow', severity: 'warn', title: 'Zmiana bierze udział w podejrzanej zależności orders → payments', file: 'api/app/orders/service.py',
      detail: 'orders/service.py importuje payments, a payments importuje orders: zależność wzajemna i cykl. Ten PR dokłada kolejny import.', evidence: 'orders → payments: 1 import, payments → orders: 1 import' }),
  ],
  'pr-39': [
    obs({ id: 'ob-39-1', kind: 'tests-touched', severity: 'warn', title: 'Agent osłabił test walidacji adresu', file: 'web/src/features/checkout/AddressForm.tsx',
      detail: 'Zapis ryzyka: test kodu pocztowego dostał .skip zamiast poprawki.', evidence: 'risk: test skipped' }),
  ],
  'pr-38': [obs({ id: 'ob-38-1', kind: 'scattered', severity: 'warn', title: 'Zmiana rozlana na 4 osiedla', file: '', buildingId: null, cityId: null,
    detail: 'Zmiana dotknęła 4 osiedli; 90% PR-ów projektu dotyka najwyżej 2.', evidence: 'payments, orders, core, cart' })],
  'pr-35': [
    obs({ id: 'ob-35-1', kind: 'given-back', severity: 'bad', title: 'Agent oddał 2 pliki, których nie wolno było zmieniać', file: 'api/app/core/config.py',
      detail: 'Zmienione spoza zakresu: api/app/core/config.py, ops/compose.yml.', evidence: 'api/app/core/config.py, ops/compose.yml' }),
    obs({ id: 'ob-35-2', kind: 'rework', severity: 'warn', title: 'Agenci poprawiali ten PR 3 razy', file: '', buildingId: null, cityId: null,
      detail: '3 poprawki i 0 nieudanych zadań.', evidence: 'fixups: 3' }),
  ],
};

const AGENT: Record<string, Turn['agent']> = {
  'pr-42': { outcome: 'rework', costUsd: 4.86, fixups: 1, failedWork: 1, givenBack: 0, estates: 3, medianEstates: 2, observations: 2 },
  'pr-43': { outcome: 'trouble', costUsd: 3.92, fixups: 3, failedWork: 1, givenBack: 1, estates: 2, medianEstates: 2, observations: 3 },
  'pr-41': { outcome: 'clean', costUsd: 0.38, fixups: 0, failedWork: 0, givenBack: 0, estates: 2, medianEstates: 2, observations: 0 },
  'pr-40': { outcome: 'clean', costUsd: 1.0, fixups: 0, failedWork: 0, givenBack: 0, estates: 1, medianEstates: 2, observations: 0 },
  'pr-39': { outcome: 'trouble', costUsd: 2.9, fixups: 2, failedWork: 0, givenBack: 0, estates: 2, medianEstates: 2, observations: 1 },
  'pr-38': { outcome: 'rework', costUsd: 3.4, fixups: 2, failedWork: 0, givenBack: 0, estates: 4, medianEstates: 2, observations: 1 },
  'pr-37': { outcome: 'clean', costUsd: 1.2, fixups: 0, failedWork: 0, givenBack: 0, estates: 1, medianEstates: 2, observations: 0 },
  'pr-36': { outcome: 'rework', costUsd: 2.2, fixups: 2, failedWork: 0, givenBack: 0, estates: 2, medianEstates: 2, observations: 0 },
  'pr-35': { outcome: 'trouble', costUsd: 5.6, fixups: 3, failedWork: 0, givenBack: 2, estates: 2, medianEstates: 2, observations: 2 },
};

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

/**
 * A provisional free lot for a file without a building (the server's role): inside its area 3 m from the border and
 * 2.5 m from buildings, sub-areas and other sites; when the area is full, in its parent (and so on up), and at last in
 * the green just outside the top-level area.
 */
export function freeLot(w: Pick<World, 'areas' | 'buildings'>, areaId: string, path: string, nloc: number, taken: Rect[]): ChangeSite | null {
  const a = w.areas.find((x) => x.id === areaId);
  if (!a) return null;
  const size = sizeClassOf(nloc), side = size + 1.5;
  const lot = (r: Rect): ChangeSite => ({ ...r, areaId, cityId: a.cityId, kind: kindOf(path, a.cityId === 'c-web' ? 'frontend' : 'backend'), size });
  const chain: typeof w.areas = [];
  for (let x: typeof a | undefined = a; x; x = x.parentId ? w.areas.find((v) => v.id === x!.parentId) : undefined) chain.push(x);
  for (const host of chain) {
    const others = [...w.buildings, ...w.areas.filter((x) => x.parentId === host.id).map((x) => x.rect), ...taken];
    const R = host.rect;
    for (let z = R.z + 3; z + side <= R.z + R.d - 3; z += 1) for (let x = R.x + 3; x + side <= R.x + R.w - 3; x += 1) {
      const r = { x, z, w: side, d: side };
      if (others.every((o) => rectGap(r, o) >= 2.5)) return lot(r);
    }
  }
  // everything is full: the green round the top-level area, clear of every other area
  const top = chain[chain.length - 1], R = top.rect;
  const blocks = [...w.buildings, ...w.areas.filter((x) => x.id !== top.id && !chain.includes(x)).map((x) => x.rect), ...taken];
  for (let k = 0; k <= 40; k++) {
    const t = k / 40;
    for (const r of [{ x: R.x + t * (R.w - side), z: R.z - side - 4 }, { x: R.x + t * (R.w - side), z: R.z + R.d + 4 },
      { x: R.x - side - 4, z: R.z + t * (R.d - side) }, { x: R.x + R.w + 4, z: R.z + t * (R.d - side) }].map((p) => ({ ...p, w: side, d: side }))) {
      if (blocks.every((o) => rectGap(r, o) >= 3)) return lot(r);
    }
  }
  return null;
}

/** Steps of the colours sample; sites need the world (free lots), so they are computed per call. */
function coloursSteps(w: Pick<World, 'areas' | 'buildings'> | null): Step[] {
  const taken: Rect[] = [];
  const site = (path: string, areaId: string, nloc: number) => {
    const s = w ? freeLot(w, areaId, path, nloc, taken) : null;
    if (s) taken.push(s);
    return s;
  };
  const ghost = (path: string, status: Change['status'], areaId: string, nloc: number, adds: number, dels: number): Change =>
    ({ ...ch(path, status, adds, dels, false), site: site(path, areaId, nloc) });
  const rename = (from: string, to: string, areaId: string | null): Change =>
    ({ ...ch(to, 'renamed', 3, 3, false), buildingId: idOf(from), from, site: areaId ? site(to, areaId, 90) : null });
  return [
    { index: 0, title: 'Logika: kupony w zamówieniach', layer: 'logic', changes: [
      ch('api/app/orders/service.py', 'modified', 42, 11), ch('api/app/cart/totals.py', 'modified', 12, 4),
      ghost('api/app/orders/coupons.py', 'added', 'a-c-api-api-app-orders', 140, 140, 0),
      ch('api/app/payments/ledger.py', 'deleted', 0, 61),
      ghost('api/app/orders/legacy_export.py', 'deleted', 'a-c-api-api-app-orders-reports', 220, 0, 58)] },
    { index: 1, title: 'Witryna: plakietka kuponu i porządki', layer: 'ui', changes: [
      ch('web/src/features/cart/CartPage.tsx', 'modified', 18, 6),
      // a satellite file: only the homestead's garden is tinted, not the house
      { ...ch('web/src/shared/ui/Button.stories.tsx', 'modified', 24, 3), buildingId: idOf('web/src/shared/ui/Button.tsx'), annex: 'stories' },
      ghost('web/src/features/orders/detail/CouponBadge.tsx', 'added', 'a-c-web-web-src-features-orders-detail', 60, 60, 0),
      rename('web/src/shared/format.ts', 'web/src/shared/money.ts', null),
      rename('web/src/features/cart/cartApi.ts', 'web/src/shared/api/cartApi.ts', 'a-c-web-web-src-shared-api'),
      ch('web/src/features/account/OrderHistory.tsx', 'deleted', 0, 2)] },
  ];
}

export function fixtureTurn(prId: string, world: (Pick<World, 'areas' | 'buildings'> & Partial<World>) | null = null): Turn | null {
  const pr = FIXTURE_PRS.find((p) => p.id === prId);
  if (!pr) return null;
  const is42 = prId === 'pr-42';
  const old = PATHS[prId];
  const steps: Step[] = old ? [{ index: 0, title: 'Zmiany', layer: 'logic', changes: old.map((p) => ch(p, 'modified', 20, 6)) }]
    : prId === COLOURS_PR ? coloursSteps(world) : is42 ? STEPS_42 : prId === 'pr-43' ? STEPS_43 : STEPS_41;
  const base: Turn = {
    pr: { ...pr, headSha: is42 ? 'a42d15c0' : prId === 'pr-43' ? 'c43e1a7e' : prId === COLOURS_PR ? 'c0105e44' : 'b41f00te', baseRef: 'main' },
    review: is42 ? { id: 'rv-42', createdAt: '2026-12-19T16:00:00Z', verdict: 'changes_requested',
      summary: 'Dwa błędy do poprawy przed scaleniem, reszta drobna.', headSha: 'a42d15c0' } : null,
    steps,
    events: [...(is42 ? EVENTS_42 : []), ...(OBSERVATIONS[prId] ?? [])],
    budget: { crews: 3, avgFixupUsd: is42 ? 0.42 : null },
    plan: prId === 'pr-superadmin' ? { basis: 'refactor', note: 'Propozycja przebudowy: panel administracyjny i raport dzienny w jednym osiedlu, z wejściem tylko przez fasadę superadmin/__init__.py.', dependencies: [], endpoints: [], resources: [] }
      : prId === COLOURS_PR ? coloursPlan(world?.network && world.flows && world.gates && world.resources ? world as Parameters<typeof coloursPlan>[0] : null)
      : prId === 'pr-41' ? UNAVAILABLE_PLAN : EMPTY_PLAN,
    decisions: {}, phase: 'build', summary: { fixed: 0, deferred: 0, accepted: 0, open: 0, crewsUsed: 0 },
    agent: AGENT[prId] ?? null, after: false, contexts: [],
  };
  return { ...base, pr: { ...base.pr, observations: (OBSERVATIONS[prId] ?? []).length }, summary: summarize(base) };
}
