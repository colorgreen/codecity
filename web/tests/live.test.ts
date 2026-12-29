import { describe, expect, it } from 'vitest';
import { applyStatus, badgeOf, changedFiles, DEFER_MS, FALLBACK_MS, FRIDAY_MSG, GONE_MSG, LONG_POLL_S, refreshedMessage, RevisionPoller, type LiveHost, type PollDeps } from '../src/logic/live';
import { normalizeRevision, type RevisionStatus } from '../src/data/revision';
import type { Sel } from '../src/app/state';
import type { World } from '../src/types';
import { ApiError } from '../src/data/source';

const status = (o: Partial<RevisionStatus> = {}): RevisionStatus => normalizeRevision({
  revision: 1, worldRevision: 1, sha: 'a'.repeat(40), scannedAt: '2026-12-28T10:00:00Z', friday: { fingerprint: 'f1', changedAt: null },
  upstream: null, mirror: false, fetch: null, rebuilding: false, ...o,
});

function world(rev: number, paths: [string, number][], sha = 'b'.repeat(40)): World {
  return { project: { key: 'p', name: 'P', ref: 'origin/main', sha, scannedAt: '', preview: null, hypothetical: false, revision: rev },
    buildings: paths.map(([path, nloc]) => ({ id: 'b-' + path, path, nloc, functions: 1, maxCc: 1, annexes: [] })) } as unknown as World;
}

class FakeHost implements LiveHost {
  sel: Sel | null = null;
  msgs: string[] = [];
  refreshed = 0;
  loads = 0;
  isBlocked = false;
  shown: RevisionStatus | null = null;
  constructor(public world: World | null, private next: World) {}
  blocked() { return this.isBlocked; }
  async loadWorld() { this.loads++; return this.next; }
  replaceWorld(w: World) { this.world = w; }
  exists(s: Sel) { return !!this.world?.buildings.some((b) => b.id === s.id); }
  deselect() { this.sel = null; }
  async refreshData() { this.refreshed++; }
  notify(m: string) { this.msgs.push(m); }
  mapChanged(m: string) { this.msgs.push(m); }
  show(st: RevisionStatus) { this.shown = st; }
}

describe('changed files and messages', () => {
  it('counts added, removed and resized buildings', () => {
    const a = world(1, [['x.ts', 10], ['y.ts', 5], ['gone.ts', 3]]);
    const b = world(2, [['x.ts', 10], ['y.ts', 6], ['new.ts', 1]]);
    expect(changedFiles(a, b)).toBe(3);
    expect(changedFiles(a, a)).toBe(0);
  });
  it('says the short sha and the count in Polish', () => {
    expect(refreshedMessage('1234567890abc', 1)).toBe('Mapa odświeżona: 1234567 (1 zmieniony plik)');
    expect(refreshedMessage('1234567890abc', 3)).toBe('Mapa odświeżona: 1234567 (3 zmienione pliki)');
    expect(refreshedMessage('1234567890abc', 12)).toBe('Mapa odświeżona: 1234567 (12 zmienionych plików)');
  });
  it('badge: behind GitHub for a clone, a failed fetch for a mirror, nothing when fresh', () => {
    expect(badgeOf(status())).toBeNull();
    const up = { sha: 'c0ffee1234', ref: 'main', syncedAt: '2026-12-28T10:00:00Z', behind: true };
    const b = badgeOf(status({ upstream: up }), 'origin/main')!;
    expect(b.text).toBe('Mapa za GitHubem: klon nie pobrał c0ffee1');
    expect(b.title).toContain('nigdy nie pobiera');
    expect(badgeOf(status({ upstream: { ...up, behind: false } }))).toBeNull();
    const e = badgeOf(status({ mirror: true, fetch: { at: '2026-12-28T10:00:00Z', ok: false, error: 'git fetch failed: no route' } }))!;
    expect(e.text).toBe('Nie udało się pobrać: git fetch failed: no route');
    expect(e.kind).toBe('error');
  });
});

describe('applying a new revision', () => {
  it('the first answer is only the baseline', async () => {
    const h = new FakeHost(world(1, [['x.ts', 1]]), world(2, []));
    expect(await applyStatus(h, status({ revision: 4, worldRevision: 1 }), -1)).toBe(4);
    expect([h.loads, h.refreshed, h.msgs.length]).toEqual([0, 0, 0]);
  });
  it('a new world keeps the selection that still exists and says what changed', async () => {
    const h = new FakeHost(world(1, [['x.ts', 1], ['y.ts', 1]]), world(2, [['x.ts', 2], ['y.ts', 1]], 'abcdef0123'));
    h.sel = { t: 'b', id: 'b-y.ts' };
    expect(await applyStatus(h, status({ revision: 2, worldRevision: 2 }), 1)).toBe(2);
    expect(h.world!.project.revision).toBe(2);
    expect(h.sel).toEqual({ t: 'b', id: 'b-y.ts' });
    expect(h.msgs).toEqual(['Mapa odświeżona: abcdef0 (1 zmieniony plik)']);
    expect(h.refreshed).toBe(1);
  });
  it('a selection that is gone is dropped with a toast', async () => {
    const h = new FakeHost(world(1, [['x.ts', 1], ['y.ts', 1]]), world(2, [['x.ts', 1]]));
    h.sel = { t: 'b', id: 'b-y.ts' };
    await applyStatus(h, status({ revision: 2, worldRevision: 2 }), 1);
    expect(h.sel).toBeNull();
    expect(h.msgs[0]).toBe(GONE_MSG);
  });
  it('only Friday data: no world fetch, the data refreshed', async () => {
    const h = new FakeHost(world(1, [['x.ts', 1]]), world(9, []));
    const prev = status({ revision: 1 });
    expect(await applyStatus(h, status({ revision: 2, friday: { fingerprint: 'f2', changedAt: null } }), 1, prev)).toBe(2);
    expect([h.loads, h.refreshed, h.msgs]).toEqual([0, 1, [FRIDAY_MSG]]);
  });
  it('waits while the town after a PR is shown', async () => {
    const h = new FakeHost(world(1, [['x.ts', 1]]), world(2, []));
    h.isBlocked = true;
    expect(await applyStatus(h, status({ revision: 2, worldRevision: 2 }), 1)).toBe(1);
    expect(h.loads).toBe(0);
  });
});

/** Timers by hand: `flush` runs the due ones. */
function fakeDeps(answers: (() => Promise<RevisionStatus>)[], onStatus = async (st: RevisionStatus) => st.revision) {
  let t = 0;
  const timers: { at: number; fn: () => void; id: number }[] = [];
  let seq = 0;
  const calls: { after: number; wait: number; signal: AbortSignal }[] = [];
  const state = { visible: true };
  const d: PollDeps = {
    fetch: (after, wait, signal) => { calls.push({ after, wait, signal }); const a = answers.shift(); return a ? a() : new Promise(() => {}); },
    onStatus, visible: () => state.visible,
    setTimer: (fn, ms) => { timers.push({ at: t + ms, fn, id: ++seq }); return seq; },
    clearTimer: (id) => { const i = timers.findIndex((x) => x.id === id); if (i >= 0) timers.splice(i, 1); },
    now: () => t,
    missing: (e) => e instanceof ApiError && e.status === 404,
  };
  const advance = async (ms: number) => {
    t += ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const due = timers[0];
      if (!due || due.at > t) break;
      timers.shift();
      due.fn();
      for (let i = 0; i < 5; i++) await Promise.resolve();
    }
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };
  return { d, calls, timers, state, advance, tick: (ms: number) => { t += ms; } };
}

describe('the long poll', () => {
  it('asks after the known revision with the long wait and goes on at once after an answer', async () => {
    const f = fakeDeps([async () => { f.tick(2000); return status({ revision: 3 }); }]);
    const p = new RevisionPoller(f.d);
    p.start(-1);
    await f.advance(0);
    expect(f.calls[0]).toMatchObject({ after: -1, wait: LONG_POLL_S });
    expect(p.known).toBe(3);
    expect(f.calls[1]).toMatchObject({ after: 3 });
  });
  it('falls back to 30 s after an error', async () => {
    const f = fakeDeps([async () => { throw new ApiError('network', 'x'); }, async () => status({ revision: 5 })]);
    const p = new RevisionPoller(f.d);
    p.start(-1);
    await f.advance(0);
    expect(f.calls.length).toBe(1);
    await f.advance(FALLBACK_MS - 1);
    expect(f.calls.length).toBe(1);
    await f.advance(1);
    expect(f.calls.length).toBeGreaterThanOrEqual(2);
    expect(p.known).toBe(5);
  });
  it('stops for good on a server without the endpoint', async () => {
    const f = fakeDeps([async () => { throw new ApiError('not_found', 'x', 404); }]);
    const p = new RevisionPoller(f.d);
    p.start(-1);
    await f.advance(0);
    await f.advance(FALLBACK_MS * 3);
    expect(f.calls.length).toBe(1);
    expect(p.active).toBe(false);
  });
  it('pauses while the tab is hidden and checks at once when it shows again', async () => {
    const f = fakeDeps([]);                          // the first request hangs (a long poll)
    const p = new RevisionPoller(f.d);
    p.start(2);
    await f.advance(0);
    expect(f.calls.length).toBe(1);
    f.state.visible = false;
    p.visibility();
    expect(f.calls[0].signal.aborted).toBe(true);
    await f.advance(FALLBACK_MS * 4);
    expect(f.calls.length).toBe(1);
    f.state.visible = true;
    p.visibility();
    await f.advance(0);
    expect(f.calls.length).toBe(2);
    expect(f.calls[1].after).toBe(2);
  });
  it('a deferred change is tried again after a few seconds, not in a loop', async () => {
    const f = fakeDeps([async () => status({ revision: 4 }), async () => status({ revision: 4 })], async () => 2);
    const p = new RevisionPoller(f.d);
    p.start(2);
    await f.advance(0);
    expect(f.calls.length).toBe(1);
    await f.advance(DEFER_MS);
    expect(f.calls.length).toBe(2);
  });
  it('an answer at once with nothing new (no long poll on the server) slows down', async () => {
    const f = fakeDeps([async () => status({ revision: 2 }), async () => status({ revision: 2 })]);
    const p = new RevisionPoller(f.d);
    p.start(2);
    await f.advance(0);
    expect(f.calls.length).toBe(1);
    await f.advance(FALLBACK_MS);
    expect(f.calls.length).toBe(2);
  });
});
