// Toast queue, pure: at most `max` messages on screen, the same text is not shown twice (it is refreshed instead),
// a new message pushes the oldest out, and each one goes away after its time.

export interface ToastItem { id: number; msg: string; kind: 'info' | 'error'; until: number }

export const TOAST_MAX = 2;
export const TOAST_MS = { info: 3600, error: 6000 };

export class ToastQueue {
  items: ToastItem[] = [];
  private seq = 0;
  constructor(private max = TOAST_MAX) {}

  /** Add a message at time `now` (shown `ms`, by default by its kind); returns the item shown and the ids that had to go. */
  push(msg: string, kind: 'info' | 'error', now: number, ms = TOAST_MS[kind]): { item: ToastItem; removed: number[]; fresh: boolean } {
    const until = now + ms;
    const same = this.items.find((t) => t.msg === msg && t.kind === kind);
    if (same) { same.until = until; return { item: same, removed: [], fresh: false }; }
    const item = { id: ++this.seq, msg, kind, until };
    this.items.push(item);
    const removed: number[] = [];
    while (this.items.length > this.max) removed.push(this.items.shift()!.id);
    return { item, removed, fresh: true };
  }

  /** Ids whose time is up at `now` (they are dropped from the queue). */
  expire(now: number): number[] {
    const gone = this.items.filter((t) => t.until <= now).map((t) => t.id);
    if (gone.length) this.items = this.items.filter((t) => t.until > now);
    return gone;
  }

  remove(id: number): void { this.items = this.items.filter((t) => t.id !== id); }
}
