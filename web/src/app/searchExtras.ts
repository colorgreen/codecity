// What the search knows beyond the world: the classes, interfaces, functions and methods of `GET .../symbols` and the
// use cases ("Procesy"). Both are fetched on the first focus of the search field, once per project and map, never with
// the world (docs/contract.md "Symbols").
import type { App } from './app';
import { symbolEntries, useCaseEntries, type SearchEntry } from '../logic/search';
import type { UseCase } from '../logic/usecases';

export class SearchExtras {
  /** the symbols are on the way */
  loading = false;
  private symbols: SearchEntry[] = [];
  private stamp = '';
  private ucList: UseCase[] | null = null;
  private ucEntries: SearchEntry[] = [];

  constructor(private app: App) {}

  /** project and map the symbols belong to; the town after a proposal has none (they are of today's town) */
  private get want(): string {
    const app = this.app;
    return app.world && !app.hypothetical ? `${app.key}|${app.world.project.sha}` : '';
  }

  /** Fetch what is missing; resolves when the symbols are there (or failed: the search goes on without them). */
  async ensure(): Promise<void> {
    const app = this.app, want = this.want;
    if (app.usecases.available) app.usecases.ensureList();
    if (!want || !app.source.symbols || this.stamp === want) return;
    this.stamp = want;
    this.symbols = [];
    this.loading = true;
    try {
      const got = await app.source.symbols(app.key);
      if (this.stamp !== want) return;
      const idx = app.idx;
      this.symbols = got && idx ? symbolEntries(got, (bid) => !!idx.building(bid)) : [];
    } catch {
      if (this.stamp === want) this.stamp = '';           // try again on the next focus
    } finally {
      if (this.stamp === want || this.stamp === '') this.loading = false;
    }
  }

  /** The indexes to search besides the world's own. */
  lists(): SearchEntry[][] {
    const out: SearchEntry[][] = [];
    if (this.stamp && this.stamp === this.want) out.push(this.symbols);
    const ucs = this.app.usecases.available ? this.app.usecases.list : null;
    if (ucs !== this.ucList) { this.ucList = ucs; this.ucEntries = ucs ? useCaseEntries(ucs) : []; }
    out.push(this.ucEntries);
    return out;
  }
}
