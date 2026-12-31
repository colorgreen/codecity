// "Zapytaj o ten element": the conversation about what is selected (docs/contract.md, "Questions about the code"). The
// window stands beside the map and stays while the owner clicks around; an answer that comes with the window closed goes
// to the bell.
import type { App } from './app';
import { questionBody, questionTarget, targetKey, type Conversation, type QuestionTarget } from '../logic/questions';
import { notify } from '../ui/bell';
import { QuestionPanel } from '../ui/questionPanel';

const POLL_MS = 2500;

export class QuestionController {
  target: QuestionTarget | null = null;
  data: Conversation | null = null;
  error: string | null = null;
  sending = false;
  panel: QuestionPanel;
  private timer = 0;
  private seq = 0;

  constructor(root: HTMLElement, private app: App) { this.panel = new QuestionPanel(root, app, this); }

  get available(): boolean { return !!this.app.source.questions && !!this.app.world; }

  /** The place a question from here would be about. */
  here(): QuestionTarget | null {
    const app = this.app, s = app.sel, idx = app.idx;
    if (!this.available || !idx) return null;
    let link = null;
    if (s?.t === 'st' && !app.prefab.open) {
      // a bundle is named by the estate at the end where it has several files
      const roads = (s.ids ?? [s.id]).map((id) => idx.roads.get(id)).filter((r) => !!r);
      const end = (ids: string[]) => { const b = idx.building(ids[0]); return new Set(ids).size > 1 ? idx.area(b?.areaId ?? '')?.path || b?.path : b?.path; };
      const from = roads.length ? end(roads.map((r) => r.from)) : null, to = roads.length ? end(roads.map((r) => r.to)) : null;
      if (from && to) link = { from, to, count: roads.length };
    }
    return questionTarget(app.ask.input(), link);
  }

  open(target: QuestionTarget | null = this.here()): void {
    if (!target) return;
    if (!this.target || targetKey(target) !== targetKey(this.target)) { this.data = null; this.error = null; }
    this.target = target;
    this.panel.open();
    void this.load();
  }

  clear(): void { this.seq++; clearTimeout(this.timer); this.target = null; this.data = null; this.error = null; this.sending = false; this.panel.close(); }

  async load(): Promise<void> {
    const t = this.target, key = this.app.key, src = this.app.source;
    clearTimeout(this.timer);
    if (!t || !src.questions) return;
    const seq = ++this.seq, waited = !!this.data?.pending;
    try {
      const d = await src.questions(key, t.path, t.prId);
      if (seq !== this.seq) return;
      this.data = d;
      this.error = null;
      if (waited && !d.pending && !this.panel.isOpen) notify(`Friday odpowiada: ${t.title}`, 'info', { label: 'Pokaż', run: () => this.open(t) });
    } catch (e) {
      if (seq !== this.seq) return;
      this.error = (e as Error).message;
    }
    if (this.data?.pending) this.timer = window.setTimeout(() => void this.load(), POLL_MS);
    this.panel.render();
  }

  /** Send a question; true when Friday took it. */
  async send(text: string): Promise<boolean> {
    const t = this.target, src = this.app.source;
    if (!t || !src.askQuestion || this.sending || !text.trim()) return false;
    this.sending = true;
    this.error = null;
    this.panel.render();
    try {
      await src.askQuestion(this.app.key, questionBody(t, text, this.data?.thread ?? null));
      if (this.target === t) await this.load();
      return true;
    } catch (e) {
      if (this.target === t) this.error = (e as Error).message;
      return false;
    } finally {
      this.sending = false;
      this.panel.render();
    }
  }
}
