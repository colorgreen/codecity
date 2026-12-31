// Live refresh in the app (docs/contract.md "Freshness"): long-polls the open project's revision and swaps a new
// world in without a reload; a small "Przeliczam miasto…" mark and the "behind GitHub" badge next to the project picker.
import type { App } from './app';
import type { RevisionStatus } from '../data/revision';
import { isMissingEndpoint } from '../data/source';
import { applyStatus, badgeOf, REBUILDING_MSG, RevisionPoller, type LiveHost } from '../logic/live';
import { h } from '../ui/dom';
import { notify } from '../ui/bell';

export class LiveRefresh {
  private poller: RevisionPoller;
  private key = '';
  private el: HTMLElement;
  private busyEl: HTMLElement;
  private badgeEl: HTMLElement;
  status: RevisionStatus | null = null;

  constructor(root: HTMLElement, private app: App) {
    this.busyEl = h('span', { class: 'live-busy', hidden: true, role: 'status' }, h('span', { class: 'live-dot', 'aria-hidden': 'true' }), REBUILDING_MSG);
    this.badgeEl = h('span', { class: 'live-badge', hidden: true, tabindex: 0 });
    this.el = h('span', { class: 'live' }, this.busyEl, this.badgeEl);
    const project = root.querySelector('.topbar .field.project');
    if (project) project.after(this.el); else root.querySelector('.topbar')?.append(this.el);
    const host = this.host();
    this.poller = new RevisionPoller({
      fetch: (after, wait, signal) => app.source.revision!(this.key, after, wait, signal),
      onStatus: async (st) => {
        const key = this.key, prev = this.status;
        const known = await applyStatus(host, st, this.poller.known, prev);
        return key === this.key ? known : this.poller.known;
      },
      visible: () => document.visibilityState !== 'hidden',
      setTimer: (fn, ms) => window.setTimeout(fn, ms),
      clearTimer: (t) => window.clearTimeout(t as number),
      now: () => Date.now(),
      missing: isMissingEndpoint,
    });
    document.addEventListener('visibilitychange', () => this.poller.visibility());
  }

  /** Follow the project just loaded (fixture sources have no revisions: nothing happens). */
  start(key: string): void {
    this.key = key;
    this.status = null;
    this.render();
    if (!this.app.source.revision) return;
    this.poller.start(-1);
  }

  private host(): LiveHost {
    const app = this.app;
    return {
      get world() { return app.world; },
      get sel() { return app.sel; },
      blocked: () => app.hypothetical || app.move.active,
      loadWorld: () => app.source.world(this.key),
      replaceWorld: (w) => app.replaceWorldLive(w),
      exists: (s) => app.exists(s),
      deselect: () => app.deselect(),
      refreshData: async () => {
        // an open "Pull requesty" list loads again (new PRs, new statuses)
        if (app.side.is('pr')) void app.side.current?.onOpen?.();
        await Promise.all([app.turnCtl.turn ? app.turnCtl.rulesChanged(true) : Promise.resolve(), app.insights.load(), app.work.load(), app.orders.load(), app.marks.load()]);
      },
      notify: (msg) => notify(msg),
      mapChanged: (msg) => app.whatsnew.offer(msg),
      show: (st) => { this.status = st; this.render(); },
    };
  }

  private render(): void {
    const st = this.status;
    this.busyEl.hidden = !st?.rebuilding;
    const b = badgeOf(st, this.app.world?.project.ref ?? '');
    this.badgeEl.hidden = !b;
    if (b) {
      this.badgeEl.textContent = b.text;
      this.badgeEl.title = b.title;
      this.badgeEl.setAttribute('aria-label', `${b.text}. ${b.title}`);
      this.badgeEl.className = 'live-badge ' + b.kind;
    }
  }
}
