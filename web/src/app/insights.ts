// Owner's view data in the app: loads Insights for the project, refreshes them every 60 s while the tab is visible
// (and after a rescan), and indexes them for the map: estate insight by area, by building, decisions, sites.
// A server without the endpoint answers null: everything owner-related stays hidden and the map behaves as before.
import type { AreaInsight, Insights, OwnerDecision, PrSummary, Site } from '../types';
import type { App } from './app';
import { estateOfArea, withoutAnswered } from '../logic/insights';
import { isMissingEndpoint } from '../data/source';
import { shownWork } from '../logic/mapLayers';

export const INSIGHT_DAYS = 30;
export const REFRESH_MS = 60_000;

/** Periodic refresh while the page is visible; pure apart from the injected timers and visibility. */
export class Refresher {
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastAt = 0;
  constructor(private run: () => void, private every = REFRESH_MS, private visible: () => boolean = () => document.visibilityState !== 'hidden',
    private now: () => number = () => Date.now()) {}

  start(): void {
    this.stop();
    this.timer = setInterval(() => this.tick(), Math.max(1000, Math.floor(this.every / 4)));
  }
  stop(): void { if (this.timer !== null) { clearInterval(this.timer); this.timer = null; } }
  /** Note a fresh load (manual or automatic). */
  mark(): void { this.lastAt = this.now(); }
  /** Run when due and visible; returns whether it ran. */
  tick(): boolean {
    if (!this.visible() || this.now() - this.lastAt < this.every) return false;
    this.lastAt = this.now();
    this.run();
    return true;
  }
}

export class InsightsController {
  data: Insights | null = null;
  /** the server answered at least once for this project (null = not offered) */
  loaded = false;
  loading = false;
  byArea = new Map<string, AreaInsight>();
  decisions = new Map<string, OwnerDecision>();
  sites = new Map<string, Site>();
  /** PR titles for the estate cards (loaded once per project, best effort) */
  prs: PrSummary[] | null = null;
  private seq = 0;
  private refresher: Refresher;
  private failedOnce = false;

  constructor(private app: App) {
    this.refresher = new Refresher(() => void this.load());
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') this.refresher.tick(); });
  }

  get available(): boolean { return !!this.data; }

  clear(): void {
    this.seq++;
    this.app.plan?.clear();
    this.set(null);
    this.loaded = false;
    this.prs = null;
    this.refresher.stop();
  }

  /** Load for the current project and keep it fresh. */
  start(): void {
    this.clear();
    if (!this.app.source.insights) return;
    void this.load();
    this.refresher.start();
    const key = this.app.key;
    this.app.source.prs(key, false).then((p) => { if (this.app.key === key) { this.prs = p; if (this.data) this.app.sync(); } }, () => {});
  }

  async load(): Promise<void> {
    const src = this.app.source, key = this.app.key;
    if (!src.insights || !key) return;
    const seq = ++this.seq;
    this.loading = true;
    this.refresher.mark();
    try {
      const [d] = await Promise.all([src.insights(key, INSIGHT_DAYS), this.app.plan.load()]);
      if (seq !== this.seq) return;
      this.loaded = true;
      this.failedOnce = false;
      this.set(d);
    } catch (e) {
      if (seq !== this.seq) return;
      // a missing endpoint hides the feature; any other failure keeps the last good data
      if (isMissingEndpoint(e)) this.set(null);
      else if (!this.failedOnce) { this.failedOnce = true; console.warn('insights', e); }
    } finally {
      if (seq === this.seq) this.loading = false;
    }
    this.app.onInsights();
  }

  /** Replace the data with an answer the server sent (e.g. after a rating). */
  replace(d: Insights | null): void { if (d) { this.set(d); this.app.onInsights(); } }

  /** Answers sent to Friday from here: hidden at once, until its database (read by the server) knows them too. */
  private answered = new Map<string, number>();
  markAnswered(id: string): void {
    this.answered.set(id, Date.now());
    this.set(this.data);
  }

  private set(next: Insights | null): void {
    const d = withoutAnswered(next, this.answered, Date.now());
    this.data = d;
    this.byArea = new Map((d?.areas ?? []).map((a) => [a.areaId, a]));
    this.decisions = new Map((d?.decisions ?? []).map((x) => [x.id, x]));
    this.sites = new Map((d?.sites ?? []).map((x) => [x.prId, x]));
  }

  /** The data as the map shows it: other people's PRs and questions only with the layer "Cudze". The indexes by id keep all. */
  get shown(): Insights | null {
    const d = this.data, on = this.app.layers.foreign;
    if (!d) return null;
    if (this.shownOf?.data !== d || this.shownOf.on !== on) this.shownOf = { data: d, on, out: { ...d, ...shownWork(d, { foreign: on }) } };
    return this.shownOf.out;
  }
  /** Only the owner's own work, whatever the layers: the lists and counts of "Gdzie patrzeć". */
  get own(): Insights | null {
    const d = this.data;
    if (!d) return null;
    if (this.ownOf?.data !== d) this.ownOf = { data: d, out: { ...d, ...shownWork(d, { foreign: false }) } };
    return this.ownOf.out;
  }
  private ownOf: { data: Insights; out: Insights } | null = null;
  private shownOf: { data: Insights; on: boolean; out: Insights } | null = null;

  /** The ranked estate an area belongs to (itself or the nearest ranked ancestor). */
  estateOfArea(areaId: string | null | undefined): AreaInsight | null {
    if (!areaId || !this.data || !this.app.idx) return null;
    return estateOfArea(this.app.idx.tree.chain(areaId).map((a) => a.id), this.byArea);
  }

  estateOfBuilding(bid: string | null | undefined): AreaInsight | null {
    return this.estateOfArea(this.app.idx?.building(bid)?.areaId);
  }

  /** The owner's own decisions, oldest first. */
  decisionList(): OwnerDecision[] { return [...(this.own?.decisions ?? [])].sort((a, b) => (b.ageHours ?? -1) - (a.ageHours ?? -1)); }
}
