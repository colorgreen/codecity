// The bubbles over buildings the owner had assessed (docs/contract.md "Refactor assessments"): how many proposals and
// cleanups of the newest assessment still wait for him. Ordering or ignoring one lowers the number.
import type { App } from './app';
import type { AssessMark } from '../logic/assess';
import { openAssessDialog } from '../ui/assessDialog';

export class AssessMarks {
  items: AssessMark[] = [];
  private seq = 0;

  constructor(private app: App) {}

  clear(): void { this.seq++; this.items = []; }

  async load(): Promise<void> {
    const src = this.app.source, key = this.app.key;
    if (!src.assessmentMarks || !key) return;
    const seq = ++this.seq;
    // an older server without the endpoint: no bubbles
    const items = await src.assessmentMarks(key).catch(() => null);
    if (seq !== this.seq || key !== this.app.key || !items) return;
    this.items = items;
    this.app.sync();
  }

  /** A click on the bubble: the building's card and the window with its proposals. */
  open(buildingId: string): void {
    const m = this.items.find((x) => x.buildingId === buildingId);
    this.app.select({ t: 'b', id: buildingId });
    if (m) void openAssessDialog(this.app, m.path, { id: m.id });
  }
}
