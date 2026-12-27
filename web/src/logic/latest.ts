// Keeps only the answer to the latest request: when the selection changes quickly, answers to older requests are
// dropped instead of overwriting the newer state. Pure (the fetch is injected), so it is testable.

export class Latest<T> {
  /** key of the current request (null: nothing wanted) */
  key: string | null = null;
  /** the answer for `key`, once it arrived */
  value: T | null = null;
  pending = false;
  private seq = 0;

  /**
   * Ask for `key`. Does nothing when it is already the current key. `onValue` runs only if the answer still belongs
   * to the current key when it arrives; `onError` likewise.
   */
  want(key: string | null, fetch: () => Promise<T>, onValue: (v: T) => void, onError?: (e: unknown) => void): void {
    if (key === this.key) return;
    this.key = key;
    this.value = null;
    const seq = ++this.seq;
    if (key === null) { this.pending = false; return; }
    this.pending = true;
    fetch().then((v) => {
      if (seq !== this.seq) return;
      this.value = v;
      this.pending = false;
      onValue(v);
    }, (e) => {
      if (seq !== this.seq) return;
      this.pending = false;
      onError?.(e);
    });
  }

  /** Forget the current key (the next `want` refetches). */
  reset(): void { this.want(null, () => Promise.reject(), () => {}); }
}
