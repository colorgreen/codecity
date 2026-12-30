// "Zlecenia" in the left column (ui/sideList.ts): what the owner ordered from Friday, first the outcomes he has not
// looked at yet, then the work going on, then what he has seen. A row flies to its building and opens its card.
import type { App } from '../../app/app';
import type { OrdersController } from '../../app/orders';
import type { SideListView } from '../sideList';
import { dateShort, h, num } from '../dom';
import { icon } from '../icons';
import { linkOf, orderGroups, phaseLabel, placeName, tone, whatOf, type Order, type OrderGroup } from '../../logic/orders';

const SECTION: Record<OrderGroup, string> = { check: 'Do sprawdzenia', active: 'W toku', seen: 'Sprawdzone' };
const SEEN_SHOWN = 20;

export function orderList(app: App, ctl: OrdersController): SideListView {
  const head = h('p', { class: 'sl-sum muted small' });
  const body = h('div', null);
  const el = h('div', { class: 'sl-content' }, head, body);
  let drawn: unknown = null, sig = '';

  const row = (o: Order) => {
    const href = linkOf(o), ref = o.pr ? `PR #${o.pr.number}` : o.issue ? `#${o.issue.number}` : null;
    const why = o.question ?? (o.phase === 'failed' || o.phase === 'skipped' ? o.detail : null);
    return h('li', { class: 'ord' },
      h('button', { class: 'wh-row pr-row', type: 'button', title: o.path ?? o.title, onclick: () => ctl.show(o) },
        h('span', { class: 'wh-ico ord-ico t-' + tone(o), html: icon(o.kind === 'assessment' ? 'eye' : 'site') }),
        h('span', { class: 'wh-main' },
          h('span', { class: 'wh-name clamp2' }, placeName(o)),
          h('span', { class: 'ord-phase t-' + tone(o) }, phaseLabel(o)),
          o.kind === 'issue' ? h('span', { class: 'wh-meta clamp2' }, whatOf(o)) : null,
          why ? h('span', { class: 'wh-meta clamp2' }, why) : null),
        h('span', { class: 'wh-side' }, h('span', { class: 'wh-age' }, dateShort(o.updatedAt ?? o.requestedAt ?? '')))),
      href && ref ? h('a', { class: 'link small ord-link', href, target: '_blank', rel: 'noreferrer' }, ref) : null);
  };

  const draw = () => {
    const d = ctl.data, s = `${app.key}|${ctl.unseen.length}`;
    if (d === drawn && s === sig) return;
    drawn = d;
    sig = s;
    if (!d) { head.textContent = 'Wczytuję…'; body.replaceChildren(); return; }
    head.textContent = d.available ? (d.items.length ? 'Oceny i poprawki zlecone z Code City.' : 'Nic jeszcze nie zlecono z tej mapy.') : d.reason ?? 'Friday nie odpowiada.';
    const groups = orderGroups(d.items);
    body.replaceChildren(...(['check', 'active', 'seen'] as OrderGroup[]).filter((g) => groups[g].length).map((g) =>
      h('section', { class: 'ord-sec' },
        h('div', { class: 'ord-head' }, h('h3', null, `${SECTION[g]} (${num(groups[g].length)})`),
          g === 'check' && groups.check.length > 1 ? h('button', { class: 'link small', type: 'button', onclick: () => void ctl.markSeen(groups.check) }, 'Wszystkie sprawdzone') : null),
        h('ul', { class: 'wh-list pr-rows' }, ...(g === 'seen' ? groups.seen.slice(0, SEEN_SHOWN) : groups[g]).map(row)))));
  };
  return { id: 'orders', title: 'Zlecenia', el, render: draw, onOpen: () => void ctl.load() };
}
