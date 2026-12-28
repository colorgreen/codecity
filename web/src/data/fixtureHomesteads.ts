// Fixture homesteads, previews and boundaries (the server's role in fixture mode): a few files of the invented shop
// with their satellite files as annexes on one lot, stories of two components in an invented Storybook, and the
// boundary of every estate counted from the imports and gates (docs/contract.md, "Homesteads", "Previews",
// "Boundaries").
import type { Annex, AnnexKind, Area, Boundary, Building, Gate, Rect, Road, StoryRef } from '../types';

export interface AnnexSpec { kind: AnnexKind; path: string; count?: number; nloc?: number }

const stem = (p: string) => p.slice(0, p.lastIndexOf('.'));
const dir = (p: string) => p.slice(0, p.lastIndexOf('/'));
const ts = (main: string, kinds: [AnnexKind, number?][]): AnnexSpec[] => kinds.map(([kind, count]) => ({
  kind, count, path: kind === 'stories' ? stem(main) + '.stories.tsx' : kind === 'tests' ? stem(main) + '.test.tsx' : kind === 'styles' ? stem(main) + '.module.css'
    : kind === 'fixtures' ? stem(main) + '.fixtures.ts' : kind === 'docs' ? stem(main) + '.mdx' : dir(main) + '/index.ts',
}));
const py = (main: string, kinds: [AnnexKind, number?][]): AnnexSpec[] => kinds.map(([kind, count]) => {
  const name = main.slice(main.lastIndexOf('/') + 1, -3);
  return { kind, count, path: kind === 'tests' ? `api/tests/test_${name}.py` : kind === 'fixtures' ? `${dir(main)}/${name}_fixtures.py` : `${dir(main)}/${name}.md` };
});

/** Main file -> its annexes (every annex kind appears at least once; the main files are small, so their lots have room). */
export const HOMESTEADS: Record<string, AnnexSpec[]> = {
  'web/src/shared/ui/Button.tsx': ts('web/src/shared/ui/Button.tsx', [['stories', 6], ['tests', 12], ['styles'], ['docs']]),
  'web/src/shared/ui/Modal.tsx': ts('web/src/shared/ui/Modal.tsx', [['stories', 3], ['tests', 5]]),
  'web/src/shared/ui/Spinner.tsx': ts('web/src/shared/ui/Spinner.tsx', [['stories', 2], ['styles']]),
  'web/src/shared/ui/PriceTag.tsx': ts('web/src/shared/ui/PriceTag.tsx', [['stories', 8], ['tests', 3], ['fixtures']]),
  'web/src/shared/ui/Breadcrumbs.tsx': ts('web/src/shared/ui/Breadcrumbs.tsx', [['stories', 1], ['docs']]),
  'web/src/features/cart/CartLine.tsx': ts('web/src/features/cart/CartLine.tsx', [['tests', 4], ['stories', 4]]),
  'web/src/features/checkout/PaymentForm.tsx': ts('web/src/features/checkout/PaymentForm.tsx', [['stories', 2], ['index']]),
  'api/app/cart/discounts.py': py('api/app/cart/discounts.py', [['tests', 14], ['fixtures']]),
  'api/app/payments/refunds.py': py('api/app/payments/refunds.py', [['tests', 6], ['docs']]),
};

/** Lines of code of the main files of the homesteads (small, so the house leaves room on the lot). */
export const HOMESTEAD_NLOC: Record<string, number> = {
  'web/src/shared/ui/Button.tsx': 70, 'web/src/shared/ui/Modal.tsx': 120, 'web/src/shared/ui/Spinner.tsx': 30,
  'web/src/shared/ui/PriceTag.tsx': 60, 'web/src/shared/ui/Breadcrumbs.tsx': 50, 'web/src/features/cart/CartLine.tsx': 90,
  'web/src/features/checkout/PaymentForm.tsx': 150, 'api/app/cart/discounts.py': 180, 'api/app/payments/refunds.py': 110,
};

/** The biggest footprint of the fixture (a lot of 8 with 2.5 between neighbours): a homestead takes all of it. */
export const HOMESTEAD_EDGE = 5.5;

/**
 * House and annex plots of a homestead on a square footprint, as the server would lay them out: the house at the
 * north edge in the middle (the door is there), the garden and the small yards (vats, crates, the notice board) along
 * the south, the watchtower on the east side of the house and the signpost on the west side, by the door.
 */
export function homesteadPlots(foot: Rect, houseEdge: number, specs: readonly AnnexSpec[]): { house: Rect; plots: Rect[] } {
  const hw = Math.min(houseEdge, foot.w), hd = Math.min(houseEdge, foot.d);
  const house: Rect = { x: foot.x + (foot.w - hw) / 2, z: foot.z, w: hw, d: hd };
  const side = (foot.w - hw) / 2, south = foot.d - hd;
  const east: Rect = { x: house.x + hw, z: foot.z, w: side, d: hd }, west: Rect = { x: foot.x, z: foot.z, w: side, d: hd };
  const plots: Rect[] = new Array(specs.length);
  const rest: number[] = [];
  let westUsed = false, eastUsed = false;
  specs.forEach((s, i) => {
    if (s.kind === 'tests' && !eastUsed && side >= 0.8) { plots[i] = east; eastUsed = true; }
    else if (s.kind === 'index' && !westUsed && side >= 0.6) { plots[i] = west; westUsed = true; }
    else rest.push(i);
  });
  // the notice board goes west of the house when the signpost does not stand there; the rest share the south strip
  const docs = rest.find((i) => specs[i].kind === 'docs');
  if (docs !== undefined && !westUsed && side >= 0.8 && rest.length > 2) { plots[docs] = west; westUsed = true; rest.splice(rest.indexOf(docs), 1); }
  const garden = rest.find((i) => specs[i].kind === 'stories');
  const others = rest.filter((i) => i !== garden);
  const gw = garden === undefined ? 0 : others.length ? foot.w * (others.length === 1 ? 0.62 : 0.55) : foot.w;
  if (garden !== undefined) plots[garden] = { x: foot.x, z: foot.z + hd, w: gw, d: south };
  others.forEach((i, k) => {
    const w = (foot.w - gw) / others.length;
    plots[i] = { x: foot.x + gw + k * w, z: foot.z + hd, w, d: south };
  });
  return { house, plots };
}

/**
 * Turn the listed buildings into homesteads (in place, before roads are planned): the footprint grows to the whole lot
 * (centred, still 2.5 from the neighbours), the house keeps the size of the main file's model, the annexes get plots.
 */
export function applyHomesteads(buildings: Building[], lotOf: (b: Building) => { x: number; z: number }, lot: number): void {
  for (const b of buildings) {
    const specs = HOMESTEADS[b.path];
    if (!specs) continue;
    const l = lotOf(b), e = HOMESTEAD_EDGE;
    const foot: Rect = { x: l.x + (lot - e) / 2, z: l.z + (lot - e) / 2, w: e, d: e };
    const { house, plots } = homesteadPlots(foot, b.size + 1.5, specs);
    Object.assign(b, foot);
    b.house = house;
    b.annexes = specs.map((s, i): Annex => ({ kind: s.kind, path: s.path, nloc: s.nloc ?? 20 + ((s.count ?? 2) * 11), count: s.count ?? null, ...plots[i] }));
    if (b.annexes.some((a) => a.kind === 'tests')) b.hasTests = true;
  }
}

/** Stories of the invented Storybook: two components (one of them with a story that fails to render). */
export const FIXTURE_STORIES: Record<string, StoryRef[]> = {
  'web/src/shared/ui/Button.tsx': [
    { id: 'ui-button--glowny', name: 'Główny' }, { id: 'ui-button--drugorzedny', name: 'Drugorzędny' }, { id: 'ui-button--wylaczony', name: 'Wyłączony' },
    { id: 'ui-button--z-ikona', name: 'Z ikoną' }, { id: 'ui-button--maly', name: 'Mały' }, { id: 'ui-button--duzy', name: 'Duży' },
    { id: 'ui-button--ladowanie', name: 'Ładowanie' }, { id: 'ui-button--zepsuty', name: 'Zepsuty (błąd)' }],
  'web/src/shared/ui/table/DataTable.tsx': [
    { id: 'ui-datatable--zamowienia', name: 'Zamówienia' }, { id: 'ui-datatable--pusta', name: 'Pusta' }, { id: 'ui-datatable--sortowanie', name: 'Sortowanie' }],
};

/**
 * Boundaries of every area, as the contract counts them over the subtree: entrances are the buildings imported from
 * outside (imports of `entry` buildings are wiring and do not count), gates are those whose handler stands inside.
 */
export function fixtureBoundaries(areas: Area[], buildings: Building[], roads: Road[], gates: Gate[]): void {
  const byId = new Map(buildings.map((b) => [b.id, b]));
  const parent = new Map(areas.map((a) => [a.id, a.parentId]));
  const within = (areaId: string, root: string) => { for (let x: string | null | undefined = areaId; x; x = parent.get(x)) if (x === root) return true; return false; };
  for (const a of areas) {
    const inside = (bid: string) => { const b = byId.get(bid); return !!b && within(b.areaId, a.id); };
    const mine = buildings.filter((b) => within(b.areaId, a.id));
    const entrances = new Set<string>(), inAreas = new Set<string>(), outAreas = new Set<string>();
    let inbound = 0, outbound = 0, internal = 0;
    for (const r of roads) {
      const fi = inside(r.from), ti = inside(r.to);
      if (fi && ti) { internal++; continue; }
      if (ti && !fi) {
        const from = byId.get(r.from);
        if (!from || from.kind === 'entry') continue;
        entrances.add(r.to); inbound++; inAreas.add(from.areaId);
      } else if (fi && !ti) { outbound++; const to = byId.get(r.to); if (to) outAreas.add(to.areaId); }
    }
    const gs = gates.filter((g) => inside(g.buildingId));
    const boundary: Boundary = {
      buildings: mine.length, gates: gs.length, endpoints: gs.reduce((s, g) => s + g.endpoints.length, 0),
      entrances: [...entrances], inbound: { imports: inbound, areas: inAreas.size }, outbound: { imports: outbound, areas: outAreas.size },
      // the contract's rule: reached from outside (an entrance or a gate) through at most one building and at most one gate, two buildings or more
      internal, sealed: entrances.size <= 1 && gs.length <= 1 && entrances.size + gs.length >= 1 && mine.length >= 2,
    };
    a.boundary = boundary;
  }
}

/**
 * The page of one invented story (the fixture has no Storybook build): the component centred, as Storybook shows it.
 * It tells the card it rendered (or failed) on the Storybook channel, like a real build does.
 */
export function fixturePreviewPage(storyId: string): string {
  const [comp, story = ''] = storyId.split('--');
  const btn = (label: string, style: string) => `<button style="font:600 15px system-ui;border-radius:8px;padding:10px 18px;border:0;${style}">${label}</button>`;
  const BUTTONS: Record<string, string> = {
    glowny: btn('Dodaj do koszyka', 'background:#2f6fde;color:#fff'),
    drugorzedny: btn('Anuluj', 'background:#fff;color:#2f6fde;border:2px solid #2f6fde'),
    wylaczony: btn('Dodaj do koszyka', 'background:#c9ced6;color:#fff;cursor:not-allowed'),
    'z-ikona': btn('🛒&nbsp; Do kasy', 'background:#2f6fde;color:#fff'),
    maly: btn('OK', 'background:#2f6fde;color:#fff;padding:5px 10px;font-size:12px'),
    duzy: btn('Zamów teraz', 'background:#2f6fde;color:#fff;padding:16px 30px;font-size:19px'),
    ladowanie: btn('Wysyłam…', 'background:#7da2e8;color:#fff'),
  };
  const table = (rows: string[][]) => `<table style="font:13px system-ui;border-collapse:collapse;min-width:260px">${rows.map((r, i) =>
    `<tr>${r.map((c) => `<${i ? 'td' : 'th'} style="border-bottom:1px solid #ddd;padding:5px 9px;text-align:left">${c}</${i ? 'td' : 'th'}>`).join('')}</tr>`).join('')}</table>`;
  const TABLES: Record<string, string> = {
    zamowienia: table([['Nr', 'Data', 'Kwota'], ['1043', '12.12', '129,00 zł'], ['1042', '11.12', '54,90 zł'], ['1041', '10.12', '310,00 zł']]),
    pusta: table([['Nr', 'Data', 'Kwota'], ['—', 'Brak zamówień', '']]),
    sortowanie: table([['Nr', 'Data ▼', 'Kwota'], ['1043', '12.12', '129,00 zł'], ['1041', '10.12', '310,00 zł']]),
  };
  const body = comp === 'ui-button' ? BUTTONS[story] : comp === 'ui-datatable' ? TABLES[story] : undefined;
  const event = body ? 'storyRendered' : 'storyErrored';
  const msg = JSON.stringify({ key: 'storybook-channel', event: { type: event, args: [{ storyId, title: body ? '' : 'Error: Cannot read properties of undefined (reading \'variant\')' }] } });
  return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{height:100%;margin:0;background:#fff}body{display:flex;align-items:center;justify-content:center}</style></head>`
    + `<body>${body ?? '<pre style="color:#b3121a;font:12px monospace">TypeError: Cannot read properties of undefined (reading \'variant\')</pre>'}`
    + `<script>setTimeout(function(){parent.postMessage(${JSON.stringify(msg)},'*')},120)</script></body></html>`;
}
