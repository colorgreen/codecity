// Work on buildings in the app (docs/contract.md "Work on a building"): what the owner ordered here and how far Friday
// got with it. Loaded with the project, again on every new revision (app/live.ts: Friday's work counts in its
// fingerprint, so queued -> running -> PR shows without a reload) and right after an order from a card.
import type { App } from './app';
import { workByBuilding, type WorkItem } from '../logic/work';

export class WorkController {
  items: WorkItem[] = [];
  byBuilding = new Map<string, WorkItem>();
  private seq = 0;

  constructor(private app: App) {}

  clear(): void { this.seq++; this.set([]); }

  async load(): Promise<void> {
    const src = this.app.source, key = this.app.key;
    if (!src.work || !key) return;
    const seq = ++this.seq;
    // an older server without the endpoint, or Friday unreachable: no marks, the map stays as it was
    const items = await src.work(key).catch(() => null);
    if (seq !== this.seq || key !== this.app.key || items === null) return;
    this.set(items);
    this.app.sync();
  }

  private set(items: WorkItem[]): void {
    this.items = items;
    this.byBuilding = workByBuilding(items);
  }
}
