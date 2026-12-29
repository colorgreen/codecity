// Live refresh of the open project (docs/contract.md "Freshness"), pure: the long poll of the project's revision, what
// a new revision means (a new world, or new data from Friday), the messages and the badge. The DOM side is app/live.ts.
import type { RevisionStatus } from '../data/revision';
import type { World } from '../types';
import type { Sel } from '../app/state';
import { plural } from './plural';

export const LONG_POLL_S = 25;
export const FALLBACK_MS = 30_000;
/** a change that has to wait (the town after a PR is shown, an estate is being moved) is tried again after this */
export const DEFER_MS = 5_000;

export const GONE_MSG = 'Obiekt zniknął po odświeżeniu';
export const FRIDAY_MSG = 'Nowe dane z Friday';
export const REBUILDING_MSG = 'Przeliczam miasto…';

/** Files whose building appeared, disappeared or changed its size (lines, functions, complexity) between two worlds. */
export function changedFiles(before: World | null, after: World): number {
  if (!before) return after.buildings.length;
  const sig = (w: World) => new Map(w.buildings.map((b) => [b.path, `${b.nloc}/${b.functions}/${b.maxCc}/${b.annexes.length}`]));
  const a = sig(before), b = sig(after);
  let n = 0;
  for (const [p, s] of b) if (a.get(p) !== s) n++;
  for (const p of a.keys()) if (!b.has(p)) n++;
  return n;
}

export function refreshedMessage(sha: string, files: number): string {
  return `Mapa odświeżona: ${sha.slice(0, 7)} (${files} ${plural(files, 'zmieniony plik', 'zmienione pliki', 'zmienionych plików')})`;
}

export interface Badge { text: string; title: string; kind: 'behind' | 'error' }

/** The discreet badge by the project picker: a failed fetch of the mirror, or the map behind GitHub; null when fresh. */
export function badgeOf(st: RevisionStatus | null, ref = ''): Badge | null {
  if (!st) return null;
  if (st.mirror && st.fetch && !st.fetch.ok) {
    return { kind: 'error', text: `Nie udało się pobrać: ${st.fetch.error ?? 'nieznany błąd'}`,
      title: `Code City trzyma własną kopię repozytorium (mirror) i pobiera ją sam. Ostatnia próba${st.fetch.at ? ' ' + timeText(st.fetch.at) : ''} `
        + 'nie powiodła się; mapa pokazuje ostatnio pobrany stan.' };
  }
  const up = st.upstream;
  if (!up?.behind) return null;
  const short = up.sha.slice(0, 7);
  const seen = up.syncedAt ? ` (Friday sprawdził GitHuba ${timeText(up.syncedAt)})` : '';
  if (st.mirror) {
    return { kind: 'behind', text: `Mapa za GitHubem: kopia nie pobrała jeszcze ${short}`,
      title: `Na GitHubie gałąź ${up.ref} wskazuje ${short}${seen}. Code City pobiera swoją kopię (mirror) sam, `
        + 'najczęściej raz na minutę; mapa odświeży się po pobraniu.' };
  }
  return { kind: 'behind', text: `Mapa za GitHubem: klon nie pobrał ${short}`,
    title: `Na GitHubie gałąź ${up.ref} wskazuje ${short}${seen}, a mapa jest zbudowana z ${ref || 'refa'} lokalnego klonu, `
      + 'który tego commita jeszcze nie ma. Code City nigdy nie pobiera zmian do skonfigurowanego klonu (czyta go tylko '
      + 'do odczytu). Klon aktualizuje ten, kto w nim robi git fetch: klon Friday pobiera sam Friday co kilka minut, inne '
      + 'trzeba pobrać ręcznie albo włączyć w konfiguracji projektu mirror = true (własna kopia Code City).' };
}

function timeText(iso: string): string {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? iso : d.toLocaleString('pl-PL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

// -- the long poll -----------------------------------------------------------------------------------------------------

export interface PollDeps {
  fetch(after: number, wait: number, signal: AbortSignal): Promise<RevisionStatus>;
  /** handle an answer; returns the revision now known (the old one when the change has to wait) */
  onStatus(st: RevisionStatus): Promise<number>;
  visible(): boolean;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(h: unknown): void;
  now(): number;
  /** the server has no such endpoint (an older one): polling stops */
  missing(e: unknown): boolean;
}

/**
 * Long-polls the revision: one request at a time, held by the server up to LONG_POLL_S; after an error every
 * FALLBACK_MS; nothing while the tab is hidden (the request in flight is aborted), an immediate check when it shows
 * again.
 */
export class RevisionPoller {
  known = -1;
  private timer: unknown = null;
  private ctl: AbortController | null = null;
  private stopped = true;
  private gen = 0;

  constructor(private d: PollDeps) {}

  get active(): boolean { return !this.stopped; }

  start(known = -1): void {
    this.stop();
    this.stopped = false;
    this.known = known;
    this.schedule(0);
  }

  stop(): void {
    this.stopped = true;
    this.gen++;
    this.clear();
    this.ctl?.abort();
    this.ctl = null;
  }

  /** Call on `visibilitychange`. */
  visibility(): void {
    if (this.stopped) return;
    if (!this.d.visible()) {
      this.clear();
      this.gen++;
      this.ctl?.abort();
      this.ctl = null;
    } else if (!this.ctl) this.schedule(0);
  }

  private clear(): void { if (this.timer !== null) { this.d.clearTimer(this.timer); this.timer = null; } }

  private schedule(ms: number): void {
    this.clear();
    this.timer = this.d.setTimer(() => { this.timer = null; void this.run(); }, ms);
  }

  async run(): Promise<void> {
    if (this.stopped || this.ctl || !this.d.visible()) return;
    const gen = this.gen, ctl = new AbortController(), t0 = this.d.now(), before = this.known;
    this.ctl = ctl;
    let st: RevisionStatus;
    try {
      st = await this.d.fetch(before, LONG_POLL_S, ctl.signal);
    } catch (e) {
      if (gen !== this.gen) return;            // aborted: hidden or stopped
      this.ctl = null;
      if (this.d.missing(e)) { this.stopped = true; return; }
      this.schedule(FALLBACK_MS);
      return;
    }
    if (gen !== this.gen) return;
    this.ctl = null;
    let known = before;
    try { known = await this.d.onStatus(st); } catch { this.schedule(FALLBACK_MS); return; }
    if (gen !== this.gen) return;
    this.known = known;
    // a server that answers at once with nothing new (no long poll): poll slowly instead of spinning
    if (known !== st.revision) this.schedule(DEFER_MS);
    else if (st.revision === before && this.d.now() - t0 < 1000) this.schedule(FALLBACK_MS);
    else this.schedule(0);
  }
}

// -- what a new revision does -------------------------------------------------------------------------------------------

export interface LiveHost {
  world: World | null;
  sel: Sel | null;
  /** a new world has to wait (the town after a PR is shown, an estate is being moved) */
  blocked(): boolean;
  loadWorld(): Promise<World>;
  /** show the new world keeping the camera, mode, lens and the open card (the selection is kept as it is) */
  replaceWorld(world: World): void;
  exists(sel: Sel): boolean;
  deselect(): void;
  /** fetch the open turn, the PR list and the insights again */
  refreshData(): Promise<void>;
  notify(msg: string): void;
  /** a newer map is shown: say so, with a way to see what changed */
  mapChanged(msg: string): void;
  /** the badge and the "rebuilding" mark */
  show(st: RevisionStatus): void;
}

/**
 * The answer of one poll. The first one is the baseline (only a world older than the server's is replaced); then a
 * new revision with a new world swaps the world in (the selection stays when it still exists), any new revision
 * refreshes the turn, the PR list and the insights ("Nowe dane z Friday" when Friday's fingerprint moved since `prev`).
 * Returns the revision now known.
 */
export async function applyStatus(host: LiveHost, st: RevisionStatus, known: number, prev: RevisionStatus | null = null): Promise<number> {
  host.show(st);
  const worldRev = host.world?.project.revision ?? 0;
  const worldNew = st.worldRevision !== null && st.worldRevision !== worldRev;
  if (known === -1 && !worldNew) return st.revision;
  if (st.revision === known && !worldNew) return known;
  if (worldNew && host.blocked()) return known;
  if (worldNew) {
    const before = host.world;
    const world = await host.loadWorld();
    if (before && host.world && host.world.project.key !== world.project.key) return known;   // another project now
    const sel = host.sel;
    host.replaceWorld(world);
    if (sel && !host.exists(sel)) { host.deselect(); host.notify(GONE_MSG); }
    host.mapChanged(refreshedMessage(world.project.sha, changedFiles(before, world)));
  } else if (st.friday && prev?.friday && st.friday.fingerprint !== prev.friday.fingerprint) host.notify(FRIDAY_MSG);
  // otherwise the world this tab already shows (its own rescan or move) or newly fetched PR heads: refresh quietly
  await host.refreshData();
  return st.revision;
}
