// What the building card knows about its file beyond the map: the findings the owner ignored, issues that name the file
// and the file's assessments (ordered from the card, followed until they are done).
import type { App } from './app';
import type { AssessList, Assessment } from '../logic/assess';
import { waiting } from '../logic/assess';
import type { FileFindings, FindingAction, FindingRow } from '../logic/findings';
import { costText } from '../logic/prod';
import { toast } from '../ui/dom';
import { prOf } from '../ui/assessDialog';

const POLL_MS = 2500;
export const ASSESSING = 'assess';

export interface FileState { path: string; loading: boolean; findings: FileFindings | null; list: AssessList | null; done: Assessment[] }

export class FindingsController {
  private st: FileState | null = null;
  private for = '';
  private timer = 0;
  private token = 0;
  /** the assessment or the row being sent */
  busy: string | null = null;

  constructor(private app: App) {}

  private id(path: string): string { return `${this.app.key}|${prOf(this.app, path)?.number ?? ''}|${path}`; }

  /** The state of a file; asked for the first time it starts loading (the card is drawn again when it arrives). */
  of(path: string): FileState {
    if (this.for !== this.id(path) || !this.st) {
      this.for = this.id(path);
      this.st = { path, loading: true, findings: null, list: null, done: [] };
      void this.load(path);
    }
    return this.st;
  }

  /** Forget the file: the next look asks the server again (a new world, another project). */
  reset(): void { clearTimeout(this.timer); this.token++; this.st = null; this.for = ''; this.busy = null; }

  async load(path: string): Promise<void> {
    clearTimeout(this.timer);
    const mine = ++this.token, src = this.app.source, key = this.app.key, want = this.id(path), number = prOf(this.app, path)?.number ?? null;
    const [findings, list] = await Promise.all([
      src.findings?.(key, path).catch(() => null) ?? null, src.assessments?.(key, path).catch(() => null) ?? null]);
    const mods = (list?.items ?? []).filter((a) => a.kind === 'module' && a.number === number);
    const done = (await Promise.all(mods.filter((a) => a.state === 'done' && a.atHead !== false).map((a) => src.assessment!(key, a.id).catch(() => null))))
      .filter((a): a is Assessment => !!a?.data);
    if (mine !== this.token || this.for !== want) return;
    const was = this.st?.path === path && !!this.st.list?.items.some(waiting);
    this.st = { path, loading: false, findings, list: list && { ...list, items: mods }, done };
    // an assessment ordered here is done: its bubble appears
    if (was && !mods.some(waiting)) void this.app.marks.load();
    if (mods.some(waiting)) this.timer = window.setTimeout(() => void this.load(path), POLL_MS);
    this.app.sync();
  }

  /** "Oceń refaktor" of the card: Friday assesses the whole file; `refresh` = again, although an answer is there. */
  async assess(path: string, refresh = false): Promise<void> {
    if (this.busy) return;
    this.busy = ASSESSING;
    this.app.sync();
    const pr = prOf(this.app, path);
    try {
      await this.app.source.assessOrder!(this.app.key, { kind: 'module', path, symbol: '', line: null, focus: '', refresh, ...(pr ? { prId: pr.id } : {}) });
      void this.app.orders.load();
    } catch (e) { toast((e as Error).message, 'error'); }
    this.busy = null;
    await this.load(path);
  }

  /** `known`: the file's findings when the caller shows them itself (the window of an assessment). True when it was done. */
  async act(path: string, row: FindingRow, action: FindingAction, known = this.st?.findings ?? null): Promise<boolean> {
    if (this.busy) return false;
    const src = this.app.source, key = this.app.key;
    if (action !== 'ignore') {
      const why = known?.canOrder ? null : known?.reason ?? 'Serwer nie obsługuje zleceń.';
      if (why) { toast(why); return false; }
      const fix = action === 'fix';
      const ok = await this.app.prod.ui.confirm({ title: fix ? row.go ?? 'Popraw' : 'Zgłoś jako issue', localReason: null, steps: [{ kind: 'finding', body: {}, title: `${row.name}: ${row.what}`,
        effect: fix ? 'Friday założy issue na GitHubie i od razu zleci poprawkę: osobny PR z recenzją.' : 'Friday założy issue na GitHubie. Niczego nie zmieni w kodzie.',
        cost: fix ? costText(this.app.prod.status?.costs ?? {}, 'implement', 'implementację') ?? 'Poprawka kosztuje: model pisze kod.' : 'Bez kosztu modelu.', link: null }] });
      if (!ok) return false;
    }
    let sent = true;
    this.busy = row.key;
    this.app.sync();
    try {
      if (action === 'ignore') await src.ignoreFinding!(key, row.key, row.state !== 'ignored');
      else toast(await src.orderFinding!(key, { ...row.order, implement: action === 'fix' }));
    } catch (e) { sent = false; toast((e as Error).message, 'error'); }
    this.busy = null;
    // an order stands on the map at once (its mark follows Friday on every new revision)
    if (sent) void this.app.marks.load();
    if (sent && action !== 'ignore') { void this.app.work.load(); void this.app.orders.load(); }
    await this.load(path);
    return sent;
  }
}
