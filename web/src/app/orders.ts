// "Zlecenia" in the app (docs/contract.md "Orders"): the orders of the open project, loaded with it, on every new
// revision and right after an order; a notice in the bell when one needs a look, with a button that goes there.
import type { App } from './app';
import { news, phaseLabel, placeName, placeOf, type Order, type OrderList } from '../logic/orders';
import { orderList, type OrderListView } from '../ui/lists/orderList';
import { plural, toast } from '../ui/dom';
import { notify } from '../ui/bell';

export class OrdersController {
  data: OrderList | null = null;
  list: OrderListView;
  private seq = 0;

  constructor(private app: App) { this.list = orderList(app, this); }

  get items(): Order[] { return this.data?.items ?? []; }
  get unseen(): Order[] { return this.items.filter((o) => o.unseen); }

  clear(): void { this.seq++; this.data = null; }
  /** The top bar's button: the list opens on what waits for a look, whatever tab was used last. */
  toggle(): void { if (this.app.side.is(this.list.id)) this.app.side.close(); else this.openCheck(); }
  private openCheck(): void { this.list.setTab('check'); this.app.side.open(this.list); }

  async load(): Promise<void> {
    const src = this.app.source, key = this.app.key;
    if (!src.orders || !key) return;
    const seq = ++this.seq;
    // an older server or a dropped connection: the last list stays
    const got = await src.orders(key).catch(() => null);
    if (seq !== this.seq || key !== this.app.key || !got) return;
    const before = this.data;
    // Friday out of reach for a moment must not empty the list, nor announce everything again when it is back
    this.data = got.available || !before ? got : { ...got, items: before.items };
    this.app.sync();
    this.announce(news(before?.items ?? [], this.items));
  }

  private announce(fresh: Order[]): void {
    if (fresh.length === 1) {
      const o = fresh[0];
      notify(`${placeName(o)}: ${phaseLabel(o)}`, o.phase === 'failed' ? 'error' : 'info', { label: 'Pokaż', run: () => this.show(o) });
    } else if (fresh.length) {
      const n = fresh.length;
      notify(`${n} ${plural(n, 'zlecenie', 'zlecenia', 'zleceń')} do sprawdzenia`, 'info', { label: 'Pokaż listę', run: () => this.openCheck() });
    }
  }

  /** Go to the building (or the estate) of an order. It stays "Do sprawdzenia" until the owner says he has seen it. */
  show(o: Order): void {
    const app = this.app, place = placeOf(o);
    if (!place || !app.exists(place)) { toast('Tego miejsca nie ma już na mapie.'); return; }
    app.side.picked();
    // the building stands on today's map: leave a PR's review or another view first
    if (app.prefab.open) app.prefab.exit();
    if (app.nav.active) {
      const list = app.side.is(this.list.id) && !app.compact;
      app.nav.home();
      if (list) app.side.open(this.list);
    }
    app.select(place, true);
  }

  async markSeen(orders: Order[]): Promise<void> {
    const app = this.app, key = app.key, open = orders.filter((o) => o.unseen);
    if (!open.length || !app.source.seenOrders) return;
    for (const o of open) o.unseen = false;
    app.sync();
    try { await app.source.seenOrders(key, open.map((o) => ({ id: o.id, state: o.state }))); } catch (e) {
      for (const o of open) o.unseen = true;
      if (key === app.key) app.sync();
      toast('Nie udało się zapisać, że zlecenie jest sprawdzone: ' + (e as Error).message, 'error');
    }
  }
}
