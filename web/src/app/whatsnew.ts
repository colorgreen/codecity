// "Co się zmieniło": remembers in this browser the commit of the map the owner saw last and offers what changed since
// (a notice in the bell on opening the project and after a live refresh; always in the "⋯" menu).
import type { App } from './app';
import { readSeen, saveSeen, type Since } from '../logic/whatsnew';
import { notify } from '../ui/bell';
import { openWhatsNew } from '../ui/whatsNewDialog';

const store = (): Storage | null => { try { return window.localStorage; } catch { return null; } };

export class WhatsNewController {
  /** the commit seen on the last visit; kept for the whole visit, so the window can be opened again */
  private base: string | null = null;

  constructor(private app: App) {}

  get available(): boolean { return !!this.app.source.whatChanged; }

  /** A project was opened. The first visit only remembers the commit: there is nothing to compare with. */
  start(): void {
    const sha = this.app.world?.project.sha ?? '';
    this.base = null;
    if (!this.available || !sha) return;
    this.base = readSeen(store(), this.app.key);
    if (!this.base) { saveSeen(store(), this.app.key, sha); this.base = sha; return; }
    if (this.base !== sha) this.offer('Mapa zmieniła się od ostatniej wizyty.');
  }

  /** A notice in the bell with "Co się zmieniło"; the live refresh uses it too. */
  offer(msg: string): void { notify(msg, 'info', this.available ? { label: 'Co się zmieniło', run: () => this.open() } : null); }

  /** Since the last visit; without one (or when nothing is new since then) the last days. */
  open(): void {
    if (!this.available) return;
    const sha = this.app.world?.project.sha ?? '';
    const last: Since | null = this.base && this.base !== sha ? { sha: this.base } : null;
    openWhatsNew(this.app, last);
  }

  /** The owner saw the list up to this commit. */
  seen(sha: string): void { saveSeen(store(), this.app.key, sha); }
}
