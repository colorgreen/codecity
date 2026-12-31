// The bell: what happened while the owner looked elsewhere (an order done, the map changed), newest first. Unlike a
// toast nothing here goes away by itself; the same message is told once and moves to the top. Pure.
export interface Notice { id: number; at: number; text: string; tone: 'info' | 'error'; seen: boolean; action: { label: string; run: () => void } | null }

export const NOTICES_MAX = 30;

export class NoticeLog {
  items: Notice[] = [];
  private seq = 0;

  get unseen(): number { return this.items.filter((n) => !n.seen).length; }

  add(text: string, at: number, tone: Notice['tone'] = 'info', action: Notice['action'] = null, seen = false): Notice {
    const n: Notice = { id: ++this.seq, at, text, tone, seen, action };
    this.items = [n, ...this.items.filter((x) => x.text !== text)].slice(0, NOTICES_MAX);
    return n;
  }
  seeAll(): void { for (const n of this.items) n.seen = true; }
  clear(): void { this.items = []; }
}
