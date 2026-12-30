// The estate split in fixture mode (docs/contract.md, "Estate split: a package plan from Friday"): the estate
// `api/app/core` of the shop with two versions of Friday's plan (the second made from the owner's instructions), a plan
// that keeps `api/app/cart` as it is, new versions and the final order played locally, and the town after a plan laid
// out by the same pipeline as the server's (the estates pinned where they stand).
import type { World } from '../types';
import { ApiError } from './source';
import { buildFixtureWorld, type FixtureOptions } from './fixtureWorld';

type Json = Record<string, unknown>;
interface Est { id: string; name: string; responsibility: string; files: string[]; nloc: number; imports: number; risk: 'low' | 'medium' | 'high'; why: string; dependsOn: string[] }

const CORE = 'api/app/core';
const at = (f: string) => `${CORE}/${f}`;
const EST: Record<string, Est> = {
  http: { id: 'http', name: 'Obsługa żądań', responsibility: 'Błędy, middleware i stronicowanie odpowiedzi HTTP.', files: ['errors.py', 'middleware.py', 'pagination.py'],
    nloc: 410, imports: 7, risk: 'low', why: 'Nie importuje reszty rdzenia: przeniesienie zmienia tylko importy routerów.', dependsOn: [] },
  ops: { id: 'ops', name: 'Panel i zadania', responsibility: 'Panel administratora i harmonogram zadań w tle.', files: ['admin.py', 'scheduler.py'],
    nloc: 390, imports: 3, risk: 'medium', why: 'Panel ma bramę /api/admin: jej handler zmienia ścieżkę.', dependsOn: ['core'] },
  infra: { id: 'infra', name: 'Baza i konfiguracja', responsibility: 'Połączenie z bazą i ustawienia aplikacji.', files: ['db.py', 'config.py'],
    nloc: 300, imports: 11, risk: 'high', why: 'Importuje ją prawie każdy moduł: 11 importów do przepisania.', dependsOn: [] },
};

function plan(ids: string[], summary: string, reasons: string[]): Json {
  const ests = ids.map((id) => EST[id]);
  const moved = new Set(ests.flatMap((e) => e.files));
  const core = ['config.py', 'db.py', 'security.py', 'admin.py', 'scheduler.py', 'errors.py', 'logging.py', 'middleware.py', 'pagination.py', 'clock.py'].filter((f) => !moved.has(f));
  return {
    verdict: 'change', summary, reasons,
    estates: ests.map((e) => ({ id: e.id, name: e.name, dir: at(e.id), responsibility: e.responsibility, files: e.files.map(at), gate: [], why: e.why, origin: 'model',
      fileCount: e.files.length, nloc: e.nloc, importsToRewrite: e.imports, dependsOn: e.dependsOn })),
    core: { files: core.map(at), reason: 'Bezpieczeństwo, logi i zegar są wspólne dla wszystkich osiedli: zostają w pakiecie.', fileCount: core.length, nloc: 120 * core.length },
    steps: ests.sort((a, b) => ['low', 'medium', 'high'].indexOf(a.risk) - ['low', 'medium', 'high'].indexOf(b.risk))
      .map((e, i, all) => ({ step: i + 1, estate: e.id, risk: e.risk, why: e.why, after: i ? all[i - 1].id : null })),
    moves: ests.flatMap((e) => e.files.map((f) => ({ from: at(f), to: `${at(e.id)}/${f}`, estate: e.id }))),
    cycles: [], warnings: ids.includes('infra') ? ['Krok „Baza i konfiguracja” przepisuje 11 importów w 8 osiedlach: najlepiej w osobnym PR-ze.'] : [],
    unassigned: [], dropped: [], facts: { path: CORE, files: 10, nloc: 1300, module: 'app.core' },
  };
}

const KEEP: Json = {
  verdict: 'keep', summary: 'Koszyk jest spójny: sześć plików jednej odpowiedzialności, podział niczego nie uprości.',
  reasons: ['Wszystkie pliki zmieniają się razem (14 wspólnych commitów).', 'Tylko router importuje go z zewnątrz.', 'Rabaty i sumy są za małe na osobne osiedla.'],
  estates: [], core: { files: [], reason: '', fileCount: 6, nloc: 980 }, steps: [], moves: [], cycles: [], warnings: [], unassigned: [], dropped: [],
  facts: { path: 'api/app/cart', files: 6, nloc: 980, module: 'app.cart' },
};

interface Row { id: number; path: string; parent: number | null; data: Json | null; state: 'queued' | 'running' | 'done' | 'failed'; request: Json; orders: { options: string[]; issues: number[] }[]; summary?: string }

/** Friday's assessments of the fixture, played in memory. */
export class FixtureSplit {
  private rows: Row[] = [
    { id: 901, path: CORE, parent: null, state: 'done', request: {}, orders: [],
      data: plan(['http', 'ops', 'infra'], 'Rdzeń to trzy role i wspólne narzędzia: warto wydzielić 3 osiedla.',
        ['Obsługa żądań i panel nie mają wspólnych importów.', 'Baza i konfiguracja to 11 importów z całego API.', 'Bezpieczeństwo, logi i zegar używa każdy: zostają.']) },
    { id: 902, path: CORE, parent: 901, state: 'done', request: { note: 'Bazy i konfiguracji nie ruszaj teraz: za dużo importów naraz.', estateNotes: [{ estate: 'infra', verdict: 'drop', note: '' }] }, orders: [],
      data: plan(['http', 'ops'], 'Po Twoich uwagach: dwa osiedla, baza i konfiguracja zostają w rdzeniu.',
        ['Obsługa żądań: 3 pliki, 7 importów, bez cykli.', 'Panel i zadania: 2 pliki i jedna brama do przepięcia.', 'Baza i konfiguracja zostają, jak chciałeś.']) },
    { id: 903, path: 'api/app/cart', parent: null, state: 'done', request: {}, orders: [], data: KEEP },
  ];
  private next = 904;
  private issue = 70;

  constructor(private world: () => World, private moves: () => FixtureOptions['moves']) {}

  private chain(r: Row): Row[] {
    let root = r;
    while (root.parent !== null) root = this.rows.find((x) => x.id === root.parent) ?? root;
    const out = [root];
    for (;;) {
      const kid = [...this.rows].reverse().find((x) => x.parent === out[out.length - 1].id && x.state !== 'failed');
      if (!kid) return out;
      out.push(kid);
    }
  }

  private view(r: Row): Json {
    const d = r.data;
    return { id: r.id, kind: 'package', path: r.path, state: r.state, error: null, sha: 'f1x7ur3a0c0de', atHead: true, example: false,
      verdict: d?.verdict ?? null, summary: d?.summary ?? null };
  }

  list(path: string): Json {
    const items = this.rows.filter((r) => r.path === path);
    const newest = items.filter((r) => !this.rows.some((x) => x.parent === r.id && x.state !== 'failed'));
    return { enabled: true, reason: null, ordersEnabled: true, ordersReason: null, avgUsd: 0.42, items: newest.reverse().map((r) => this.view(r)) };
  }

  private get(id: string): Row {
    const r = this.rows.find((x) => String(x.id) === id);
    if (!r) throw new ApiError('not_found', `Friday nie ma oceny #${id} w tym projekcie.`, 404);
    return r;
  }

  plan(id: string): Json {
    const r = this.get(id), ch = this.chain(r);
    // a version being made finishes on the next look (the fixture's "AI ocenia…")
    if (r.state !== 'done') r.state = 'done';
    const issues: Json = {};
    for (const x of ch) for (const o of x.orders) o.options.forEach((e, i) => { issues[e] = { id: o.issues[i], state: 'queued', number: null, title: '', url: null }; });
    return { ...this.view(r), data: r.data, revision: ch.indexOf(r) + 1, revisions: ch.map((x) => x.id), newest: ch[ch.length - 1] === r, request: r.request, issues };
  }

  order(body: Json): number {
    const path = String(body.path ?? '');
    if (path !== CORE && path !== 'api/app/cart') throw new ApiError('too_small', 'W przykładzie da się ocenić tylko rdzeń API (api/app/core) i koszyk.', 400);
    const revise = typeof body.revise === 'number' ? this.get(String(body.revise)) : null;
    const notes = Array.isArray(body.estateNotes) ? (body.estateNotes as Json[]) : [];
    let data: Json | null = path === CORE ? plan(['http', 'ops', 'infra'], 'Rdzeń to trzy role i wspólne narzędzia: warto wydzielić 3 osiedla.', ['Obsługa żądań i panel nie mają wspólnych importów.']) : KEEP;
    if (revise?.data) {
      const ids = ((revise.data.estates as Json[]) ?? []).map((e) => String(e.id)).filter((e) => !notes.some((n) => n.estate === e && n.verdict === 'drop'));
      data = ids.length ? plan(ids, `Po Twoich uwagach: ${ids.length} ${ids.length === 1 ? 'osiedle' : 'osiedla'}.`, ['Nowa wersja według Twoich poleceń.']) : KEEP;
    }
    const row: Row = { id: this.next++, path, parent: revise?.id ?? null, state: 'running', data, orders: [],
      request: revise ? { note: String(body.note ?? ''), estateNotes: notes.map((n) => ({ estate: n.estate, verdict: n.verdict, note: String(n.note ?? '') })) } : {} };
    this.rows.push(row);
    return row.id;
  }

  approve(id: string, body: Json): Json {
    const r = this.get(id);
    const ests = ((r.data?.estates as Json[]) ?? []).map((e) => String(e.id));
    const options = Array.isArray(body.options) ? body.options.map(String) : ests;
    const unknown = options.find((o) => !ests.includes(o));
    if (unknown) throw new ApiError('bad_estate', `Plan nie ma osiedla „${unknown}”.`, 400);
    const issues = options.map(() => this.issue++);
    r.orders.push({ options, issues });
    return { ok: true, summary: `Friday zapisał ${issues.length} ${issues.length === 1 ? 'zgłoszenie' : 'zgłoszenia'} w kolejce (przykład: nic nie wyszło na GitHuba).`, issues, sequence: true };
  }

  /** The town after a version of the plan: the files moved, every top estate pinned at its corner. */
  after(id: string): World {
    const r = this.get(id);
    const moves = ((r.data?.moves as Json[]) ?? []);
    if (!moves.length) throw new ApiError('no_after_world', 'Ten plan niczego nie przenosi: nie ma miasta po zmianie.', 404);
    const before = this.world();
    const pins: Record<string, { x: number; z: number }> = {};
    for (const a of before.areas) if (!a.parentId) pins[a.id] = { x: a.rect.x, z: a.rect.z };
    const rename = Object.fromEntries(moves.map((m) => [String(m.from), String(m.to)]));
    const w = buildFixtureWorld({ moves: this.moves(), pins, riverX0: before.terrain.river?.points[0]?.[0] ?? 0, refactor: { rename, add: [], dropImports: [], addImports: [] } });
    return { ...w, project: { ...w.project, hypothetical: true } };
  }
}
