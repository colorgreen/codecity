// Bridge card: a bridge that carries several gates (the server merges neighbours when there are too many bridges);
// lists its gates and how busy it is. A bridge with one gate opens that gate's card instead.
import type { App } from '../../app/app';
import { h, plural } from '../dom';
import { link } from '../panel';
import { allList, more, reasons, topList, verdict } from './brief';

export function bridgeCard(app: App, bridgeId: string): boolean {
  const idx = app.idx!, b = idx.bridges.get(bridgeId);
  if (!b) return false;
  const gates = b.gateIds.map((id) => idx.gates.get(id)).filter((g): g is NonNullable<typeof g> => !!g);
  const calls = gates.reduce((n, g) => n + g.endpoints.reduce((a, e) => a + e.callers.length, 0), 0);
  const from = idx.cities.get(b.fromCityId)?.name, to = b.toCityId ? idx.cities.get(b.toCityId)?.name : null;
  const gateRow = (g: (typeof gates)[number]) => h('span', null, link(g.name, () => app.select({ t: 'g', id: g.id }), 'Otwórz bramę'), h('span', { class: 'muted' }, ` · ${g.endpoints.length} ${plural(g.endpoints.length, 'furtka', 'furtki', 'furtek')}`));
  app.panel.show(b.toCityId ? 'Most' : 'Pomost', b.name,
    verdict(b.toCityId ? `Most: ${from} → ${to} · ${gates.length} ${plural(gates.length, 'brama', 'bramy', 'bram')}` : 'Pomost: tego API nikt na mapie nie woła', b.toCityId ? 'info' : 'warn'),
    reasons([calls ? `${calls} ${plural(calls, 'wywołanie', 'wywołania', 'wywołań')} z frontu, ${b.routes} ${plural(b.routes, 'droga', 'drogi', 'dróg')}` : null]),
    topList('Bramy', gates, gateRow, { score: (g) => g.endpoints.length, which: 'największe' }),
    more(allList('Bramy', gates, gateRow)));
  return true;
}
