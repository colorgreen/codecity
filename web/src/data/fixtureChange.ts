// What a change of one file does in a fixture PR (the change card), computed the way the server would from the turn
// and the sample world: findings in the file, flagged dependencies it feeds, endpoints and shapes it touches, the
// complexity of its functions, tests changed with it, and a unified diff. A few files carry authored diffs.
import type { Change, ChangeDetail, ChangeFunction, ChangeReason, ChangeTone, DiffHunk, Turn, World } from '../types';
import { ApiError } from './source';
import { rng, hashStr } from '../logic/rng';
import { latestChanges } from '../logic/after';

const KIND_ORDER = ['finding', 'dependency', 'endpoint', 'resource', 'complexity', 'tests', 'outlier', 'shape', 'cosmetic'];
const TONE_RANK: Record<ChangeTone, number> = { bad: 0, warn: 1, ok: 2 };
const NOT_LOGIC = new Set(['component', 'page', 'layout', 'config', 'other']);

/** Authored parts of the sample files (everything else is derived). */
const AUTHORED: Record<string, Partial<ChangeDetail> & { extra?: ChangeReason[] }> = {
  'api/app/cart/service.py': {
    role: 'Liczy sumy koszyka; tu wchodzi naliczanie rabatu przy zmianie ilości.',
    functions: [
      { name: 'update_qty', status: 'changed', line: 82, ccBefore: 6, ccAfter: 9, nlocBefore: 24, nlocAfter: 33 },
      { name: 'recalculate_totals', status: 'changed', line: 120, ccBefore: 7, ccAfter: 12, nlocBefore: 30, nlocAfter: 41 },
      { name: 'apply_code', status: 'added', line: 150, ccBefore: null, ccAfter: 3, nlocBefore: null, nlocAfter: 14 },
    ],
    imports: [{ status: 'added', path: 'api/app/cart/discounts.py', buildingId: 'b-api-app-cart-discounts-py', areaId: 'a-c-api-api-app-cart' }],
    diff: { truncated: false, hunks: [
      { header: '@@ -80,12 +80,16 @@ def update_qty(cart, item_id, qty):', oldStart: 80, newStart: 80, lines: [
        ' def update_qty(cart, item_id, qty):',
        '     item = _find_item(cart, item_id)',
        '     if qty <= 0:',
        '         return remove_item(cart, item_id)',
        '     item.qty = qty',
        '-    cart.total = sum(i.price * i.qty for i in cart.items)',
        '-    return cart',
        '+    cart.total = sum(i.price * i.qty for i in cart.items)',
        '+    if cart.discount_code:',
        '+        cart.total = apply_discount(cart.total, cart.discount_code)',
        '+    recalculate_totals(cart)',
        '+    return cart',
        ' ',
        ' ',
        ' def recalculate_totals(cart):'] },
      { header: '@@ -118,9 +122,19 @@ def recalculate_totals(cart):', oldStart: 118, newStart: 122, lines: [
        '     subtotal = sum(i.price * i.qty for i in cart.items)',
        '     shipping = shipping_for(cart)',
        '-    cart.total = subtotal + shipping',
        '+    discount = 0',
        '+    if cart.discount_code:',
        '+        discount = apply_discount(subtotal, cart.discount_code) - subtotal',
        '+    cart.total = subtotal + shipping + discount',
        '+    cart.discount = -discount',
        '     return cart',
        ' ',
        '+',
        '+def apply_code(cart, code):',
        '+    found = find_code(code)',
        '+    if not found or found.uses_left <= 0:',
        '+        raise InvalidCode(code)',
        '+    cart.discount_code = found',
        '+    return recalculate_totals(cart)'] },
    ] },
  },
  'api/app/cart/discounts.py': {
    role: 'Nowa reguła rabatów: walidacja kodu i wyliczenie kwoty.',
    functions: ['apply_discount', 'validate_code', 'find_code', 'percent_off', 'fixed_off', 'is_expired'].map((name, i): ChangeFunction =>
      ({ name, status: 'added', line: 8 + i * 18, ccBefore: null, ccAfter: i === 0 ? 14 : 2 + (i % 3), nlocBefore: null, nlocAfter: i === 0 ? 34 : 12 })),
    imports: [{ status: 'added', path: 'api/app/cart/models.py', buildingId: null, areaId: 'a-c-api-api-app-cart' }],
    shapes: [],
  },
  'api/app/cart/router.py': {
    role: 'Brama koszyka: nowa furtka na kod rabatowy.',
    functions: [{ name: 'apply_discount_code', status: 'added', line: 85, ccBefore: null, ccAfter: 4, nlocBefore: null, nlocAfter: 18 }],
    endpoints: [{ status: 'added', method: 'POST', path: '/api/cart/discount', endpointId: 'g-cart-e3', callers: 1 },
      { status: 'modified', method: 'GET', path: '/api/cart', endpointId: 'g-cart-e0', callers: 2 }],
    imports: [{ status: 'added', path: 'api/app/cart/models.py', buildingId: null, areaId: 'a-c-api-api-app-cart' }],
    shapes: [{ status: 'modified', name: 'CartOut', shapeId: 's-CartOut', fields: { added: ['discount', 'discountCode'], removed: [] } }],
    extra: [{ kind: 'endpoint', tone: 'warn', text: 'Zmienia odpowiedź GET /api/cart, którą wołają 2 trasy frontu', ref: { t: 'ep', id: 'g-cart-e0' } },
      { kind: 'endpoint', tone: 'ok', text: 'Nowa furtka POST /api/cart/discount', ref: { t: 'ep', id: 'g-cart-e3' } },
      { kind: 'shape', tone: 'ok', text: 'CartOut dostaje pola discount, discountCode', ref: { t: 'sh', id: 's-CartOut' } }],
  },
  'web/src/features/cart/DiscountField.tsx': {
    role: 'Pole na kod rabatowy w koszyku.',
    imports: [{ status: 'added', path: 'web/src/features/cart/cartApi.ts', buildingId: 'b-web-src-features-cart-cartapi-ts', areaId: 'a-c-web-web-src-features-cart' }],
  },
  'web/src/features/cart/CartPage.tsx': {
    imports: [{ status: 'added', path: 'web/src/features/cart/DiscountField.tsx', buildingId: 'b-web-src-features-cart-discountfield-tsx', areaId: 'a-c-web-web-src-features-cart' }],
  },
  'web/src/shared/money.ts': { nature: 'moved', diff: { truncated: false, hunks: [] } },
  'CHANGELOG.md': { nature: 'cosmetic' },
};

const PY = (i: number) => [`    total_${i} = sum(line.amount for line in rows)`, `    if not rows:`, `        return None`, `    log.info("step ${i}: %s", total_${i})`, `    return total_${i}`];
const TS = (i: number) => [`  const total${i} = rows.reduce((s, r) => s + r.amount, 0);`, `  if (!rows.length) return null;`, `  console.debug('step ${i}', total${i});`, `  return total${i};`];

/** A plausible unified diff of `adds` added and `dels` removed lines (capped at 600 lines, as the server does). */
export function synthDiff(path: string, adds: number, dels: number, fnNames: string[]): { hunks: DiffHunk[]; truncated: boolean } {
  const r = rng(hashStr(path));
  const py = path.endsWith('.py'), body = py ? PY : TS;
  const hunks: DiffHunk[] = [];
  let a = adds, d = dels, oldAt = 12 + Math.floor(r() * 20), newAt = oldAt, total = 0, truncated = false;
  for (let k = 0; (a > 0 || d > 0) && k < 8; k++) {
    const fn = fnNames[k % Math.max(1, fnNames.length)] ?? (py ? 'helper' : 'helper');
    const take = Math.min(a, Math.max(1, Math.ceil(adds / 3))), drop = Math.min(d, Math.max(0, Math.ceil(dels / 3)));
    const lines: string[] = [py ? ` def ${fn}(rows):` : ` export function ${fn}(rows: Row[]) {`];
    for (let i = 0; i < drop; i++) lines.push('-' + body(i)[i % body(i).length]);
    for (let i = 0; i < take; i++) lines.push('+' + body(i + 7)[i % body(i + 7).length]);
    lines.push(py ? ' ' : ' }');
    if (total + lines.length > 600) { truncated = true; break; }
    total += lines.length;
    const oldLen = drop + 2, newLen = take + 2;
    hunks.push({ header: `@@ -${oldAt},${oldLen} +${newAt},${newLen} @@ ${py ? 'def ' + fn : 'function ' + fn}`, oldStart: oldAt, newStart: newAt, lines });
    a -= take; d -= drop;
    oldAt += oldLen + 14 + Math.floor(r() * 30); newAt = oldAt + (adds - a) - (dels - d);
  }
  return { hunks, truncated };
}

const plural = (n: number, one: string, few: string, many: string) =>
  n === 1 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? few : many;

/** The change card of `path` in the fixture turn `turn` (404 when the PR does not change that file). */
export function fixtureChangeDetail(turn: Turn, world: World, path: string): ChangeDetail {
  const all = latestChanges(turn);
  const c: Change | undefined = all.find((x) => x.path === path);
  if (!c) throw new ApiError('not_found', 'Ten plik nie należy do tego PR.', 404);
  const au = AUTHORED[path] ?? {};
  const b = c.buildingId ? world.buildings.find((x) => x.id === c.buildingId) : undefined;
  const main = b && !c.annex ? b : undefined;
  const scenario = turn.pr.source === 'scenario';
  const unavailable = !scenario && turn.plan?.basis === 'unavailable';
  const basis: ChangeDetail['basis'] = turn.after ? 'refactor' : scenario ? 'scenario' : unavailable ? 'unavailable' : 'diff';
  const adds = c.additions ?? 0, dels = c.deletions ?? 0;
  const r = rng(hashStr(path) ^ 3);
  // a refactor's move keeps its content (contract: `nature: "moved"`)
  const nature: ChangeDetail['nature'] = basis === 'refactor' && c.status === 'renamed' ? 'moved'
    : au.nature ?? (c.status === 'added' ? 'new' : c.status === 'deleted' ? 'deleted' : c.status === 'renamed' && adds + dels <= 6 ? 'moved' : 'code');
  // functions: authored, else a guess from the building (a few of its functions changed)
  // without both blobs nothing is known about the functions
  let functions = basis === 'diff' ? au.functions ?? [] : [];
  if (basis === 'diff' && !au.functions && main && nature === 'code') {
    const n = Math.min(main.functions, 1 + Math.floor(r() * 3));
    functions = Array.from({ length: n }, (_, i): ChangeFunction => {
      const cc = 1 + Math.floor(r() * Math.max(1, main.maxCc));
      return { name: `${['load', 'build', 'check', 'format', 'save'][i % 5]}_${main.name.replace(/\..*$/, '').toLowerCase()}`, status: i === n - 1 && adds > 30 ? 'added' : 'changed',
        line: 10 + i * 30, ccBefore: i === n - 1 && adds > 30 ? null : cc, ccAfter: cc + (i === 0 ? Math.min(4, Math.floor(adds / 15)) : 0), nlocBefore: 20, nlocAfter: 20 + Math.round(adds / n) - Math.round(dels / n) };
    });
  }
  const reasons: ChangeReason[] = [];
  for (const e of turn.events) {
    // review, scenario and code-map findings only (smells and the agent's observations are no reasons of the card)
    if (!(e.source === 'review' || e.source === 'scenario' || e.source === 'codemap') || (e.file !== path && e.file !== c.from) || e.verdict === 'refuted') continue;
    reasons.push({ kind: 'finding', tone: e.severity === 'bad' ? 'bad' : e.severity === 'warn' ? 'warn' : 'ok', text: e.title, ref: { t: 'ev', id: e.id } });
  }
  (turn.plan?.dependencies ?? []).forEach((d, i) => {
    if (!d.flags.length || d.importsAfter <= d.importsBefore || !d.examples.some((x) => x.from === path)) return;
    const bad = d.flags.includes('forbidden') || d.flags.includes('cycle');
    const from = world.areas.find((a) => a.id === d.fromAreaId)?.name ?? d.fromAreaId, to = world.areas.find((a) => a.id === d.toAreaId)?.name ?? d.toAreaId;
    reasons.push({ kind: 'dependency', tone: bad ? 'bad' : 'warn', text: `Nowy import ${from} → ${to}: ${d.flags.includes('forbidden') ? 'łamie regułę planu' : d.flags.includes('cycle') ? 'zamyka cykl' : 'zależność wzajemna'}`, ref: { t: 'dep', id: String(i) } });
  });
  reasons.push(...(au.extra ?? []));
  for (const f of functions) {
    if (f.ccAfter === null) continue;
    if ((f.ccBefore ?? 0) <= 10 && f.ccAfter > 10) reasons.push({ kind: 'complexity', tone: 'warn', text: `${f.name}: złożoność ${f.ccBefore ?? 0} → ${f.ccAfter} (limit 10)`, ref: main ? { t: 'b', id: main.id } : null });
  }
  const testsChanged = all.filter((x) => x !== c && x.buildingId === c.buildingId && x.annex === 'tests').map((x) => x.path);
  if (main && !NOT_LOGIC.has(main.kind) && adds >= 20 && !testsChanged.length && c.status !== 'deleted')
    reasons.push({ kind: 'tests', tone: 'warn', text: 'Zmiana logiki bez zmiany testów', ref: main ? { t: 'b', id: main.id } : null });
  if (nature === 'cosmetic') reasons.push({ kind: 'cosmetic', tone: 'ok', text: 'Tylko komentarze i formatowanie', ref: null });
  reasons.sort((x, y) => TONE_RANK[x.tone] - TONE_RANK[y.tone] || KIND_ORDER.indexOf(x.kind) - KIND_ORDER.indexOf(y.kind));
  const tone: ChangeTone = reasons.length ? reasons[0].tone : 'ok';
  const added = functions.filter((f) => f.status === 'added').length, changed = functions.filter((f) => f.status === 'changed').length;
  const importers = b ? world.roads.filter((x) => x.to === b.id).length : 0;
  const verdict = nature === 'new' ? `Nowy plik${added ? `: ${added} ${plural(added, 'funkcja', 'funkcje', 'funkcji')}` : ''}`
    : nature === 'deleted' ? `Usunięty plik${importers ? ` (${importers} ${plural(importers, 'budynek go importował', 'budynki go importowały', 'budynków go importowało')})` : ''}`
      : nature === 'moved' ? 'Przeniesiony bez zmian treści'
        : nature === 'cosmetic' ? 'Tylko komentarze i formatowanie'
          : changed || added ? [changed ? `Zmienia ${changed} ${plural(changed, 'funkcję', 'funkcje', 'funkcji')}` : '', added ? `${changed ? 'dodaje' : 'Dodaje'} ${added}${changed ? '' : ' ' + plural(added, 'funkcję', 'funkcje', 'funkcji')}` : ''].filter(Boolean).join(', ')
            : `Zmienia ${adds + dels} ${plural(adds + dels, 'linię', 'linie', 'linii')}`;
  const diff = basis !== 'diff' ? null : au.diff ?? (nature === 'moved' ? { hunks: [], truncated: false } : synthDiff(path, adds, dels, functions.map((f) => f.name)));
  const note = basis === 'scenario' ? 'Hipotetyczny PR: znane są tylko status, liczby linii i zgłoszenia, bez diffu.'
    : basis === 'refactor' ? 'Propozycja przebudowy: plik przenosi się z tą samą treścią, diffu nie ma.'
      : basis === 'unavailable' ? 'Commitów tego PR nie ma w klonie: bez diffu i bez porównania funkcji.' : null;
  return {
    path, from: c.from, status: c.status, buildingId: c.buildingId, annex: c.annex ?? null, basis, note,
    additions: c.additions, deletions: c.deletions, nature,
    verdict: { text: verdict, tone }, reasons,
    role: au.role ?? null,
    functions,
    imports: basis === 'diff' ? au.imports ?? [] : [],
    usedBy: basis === 'diff' ? au.usedBy ?? [] : [],
    endpoints: au.endpoints ?? [],
    shapes: au.shapes ?? (c.shapeIds ?? []).map((id) => ({ status: 'modified' as const, name: id.replace(/^[a-z]-/, ''), shapeId: id, fields: { added: ['discountCode'], removed: [] } })),
    tests: { changed: testsChanged, hasTests: b ? b.hasTests : null },
    diff,
  };
}
