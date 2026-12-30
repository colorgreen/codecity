// "Zlecenia" in the left column (ui/sideList.ts): what the owner ordered from Friday, in three tabs. "Do sprawdzenia" is
// the one it opens on and stays short: a row leaves it with "Widziałem". "W toku" is the work going on, "Historia" what
// he has seen. A row flies to its building and opens its card.
import type { App } from '../../app/app';
import type { OrdersController } from '../../app/orders';
import type { SideListView } from '../sideList';
import { dateShort, h, num } from '../dom';
import { icon } from '../icons';
import { linkOf, orderGroups, phaseLabel, placeName, tone, whatOf, type Order, type OrderGroup } from '../../logic/orders';

const TABS: readonly OrderGroup[] = ['check', 'active', 'seen'];
const LABEL: Record<OrderGroup, string> = { check: 'Do sprawdzenia', active: 'W toku', seen: 'Historia' };
const EMPTY: Record<OrderGroup, string> = { check: 'Wszystko sprawdzone.', active: 'Friday nad niczym teraz nie pracuje.', seen: 'Historia jest pusta.' };
/** the history shows this many, and as many more with every "Pokaż starsze" */
const PAGE = 20;

export interface OrderListView extends SideListView { setTab(t: OrderGroup): void }

export function orderList(app: App, ctl: OrdersController): OrderListView {
  let tab: OrderGroup = 'check', shown = PAGE, drawn: unknown = null, sig = '';
  const head = h('p', { class: 'sl-sum muted small' });
  const tabs = TABS.map((t) => {
    const n = h('span', { class: 'ord-n' });
    return { t, n, el: h('button', { class: 'ord-tab', type: 'button', onclick: () => setTab(t) }, LABEL[t], n) };
  });
  const bar = h('div', { class: 'ord-tabs', role: 'group', 'aria-label': 'Które zlecenia' }, ...tabs.map((x) => x.el));
  const body = h('div', null);
  const el = h('div', { class: 'sl-content' }, bar, head, body);

  /** Mark one row; the keyboard stays in the list, on the row that took its place. */
  const seen = (o: Order, i: number) => {
    void ctl.markSeen([o]);
    const left = body.querySelectorAll<HTMLElement>('.ord-seen');
    (left[Math.min(i, left.length - 1)] ?? tabs[0].el).focus();
  };

  const row = (o: Order, i: number) => {
    const href = linkOf(o), ref = o.pr ? `PR #${o.pr.number}` : o.issue ? `#${o.issue.number}` : null;
    const why = o.question ?? (o.phase === 'failed' || o.phase === 'skipped' ? o.detail : null);
    const link = href && ref ? h('a', { class: 'link small', href, target: '_blank', rel: 'noreferrer' }, `Otwórz ${ref}`) : null;
    const mark = tab === 'check' ? h('button', { class: 'btn small ord-seen', type: 'button', 'aria-label': `Widziałem: ${placeName(o)}, ${phaseLabel(o)}`, onclick: () => seen(o, i) },
      h('span', { class: 'ico-wrap', html: icon('accept') }), 'Widziałem') : null;
    return h('li', { class: 'ord' },
      h('button', { class: 'wh-row pr-row', type: 'button', title: o.path ?? o.title, onclick: () => ctl.show(o) },
        h('span', { class: 'wh-ico ord-ico t-' + tone(o), html: icon(o.kind === 'assessment' ? 'eye' : 'site') }),
        h('span', { class: 'wh-main' },
          h('span', { class: 'wh-name clamp2' }, placeName(o)),
          h('span', { class: 'ord-phase t-' + tone(o) }, phaseLabel(o)),
          o.kind === 'issue' ? h('span', { class: 'wh-meta clamp2' }, whatOf(o)) : null,
          why ? h('span', { class: 'wh-meta clamp2' }, why) : null),
        h('span', { class: 'wh-side' }, h('span', { class: 'wh-age' }, dateShort(o.updatedAt ?? o.requestedAt ?? '')))),
      link || mark ? h('div', { class: 'ord-foot' }, link, mark) : null);
  };

  const draw = () => {
    const d = ctl.data, s = `${app.key}|${ctl.unseen.length}|${tab}|${shown}`;
    if (d === drawn && s === sig) return;
    drawn = d;
    sig = s;
    const groups = orderGroups(d?.items ?? []);
    for (const x of tabs) {
      x.el.setAttribute('aria-pressed', String(x.t === tab));
      x.n.textContent = num(groups[x.t].length);
    }
    head.textContent = !d ? 'Wczytuję…' : !d.available ? d.reason ?? 'Friday nie odpowiada.' : groups[tab].length ? '' : d.items.length ? EMPTY[tab] : 'Nic jeszcze nie zlecono z tej mapy.';
    head.hidden = !head.textContent;
    const list = groups[tab], cut = tab === 'seen' ? list.slice(0, shown) : list;
    body.replaceChildren(
      ...(tab === 'check' && list.length > 1 ? [h('div', { class: 'ord-all' }, h('button', { class: 'link small', type: 'button', onclick: () => void ctl.markSeen(list) }, 'Oznacz wszystkie jako widziane'))] : []),
      h('ul', { class: 'wh-list pr-rows' }, ...cut.map(row)),
      ...(cut.length < list.length ? [h('button', { class: 'btn ord-more', type: 'button', onclick: () => { shown += PAGE; draw(); } }, `Pokaż starsze (${num(list.length - cut.length)})`)] : []));
  };

  function setTab(t: OrderGroup): void {
    tab = t;
    shown = PAGE;
    draw();
    if (el.parentElement) el.parentElement.scrollTop = 0;
  }
  return { id: 'orders', title: 'Zlecenia', el, render: draw, onOpen: () => void ctl.load(), setTab };
}
