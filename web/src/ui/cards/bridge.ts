// Bridge card: a bridge that carries several gates (the server merges neighbours when there are too many bridges);
// lists its gates and how busy it is. A bridge with one gate opens that gate's card instead.
import type { App } from '../../app/app';
import { h } from '../dom';
import { facts, link, section } from '../panel';

export function bridgeCard(app: App, bridgeId: string): boolean {
  const idx = app.idx!, b = idx.bridges.get(bridgeId);
  if (!b) return false;
  const gates = b.gateIds.map((id) => idx.gates.get(id)).filter((g): g is NonNullable<typeof g> => !!g);
  const calls = gates.reduce((n, g) => n + g.endpoints.reduce((a, e) => a + e.callers.length, 0), 0);
  const from = idx.cities.get(b.fromCityId)?.name, to = b.toCityId ? idx.cities.get(b.toCityId)?.name : null;
  app.panel.show(b.toCityId ? 'Most' : 'Pomost', b.name,
    facts([['Z brzegu', from], ['Na brzeg', to ?? 'nikt na mapie nie woła tego API'], ['Bramy', String(gates.length)],
      ['Wywołania', String(calls)], ['Drogi', String(b.routes)]]),
    section('Bramy na tym moście', h('ul', { class: 'links' }, ...gates.map((g) => h('li', null,
      link(g.name, () => app.select({ t: 'g', id: g.id }), 'Otwórz bramę'), ` · ${g.endpoints.length} ${g.endpoints.length === 1 ? 'furtka' : 'furtek'}`)))),
    h('p', { class: 'muted' }, 'Most łączy więcej niż jedną bramę, bo sąsiednie kontrakty API przechodzą razem przez rzekę.'));
  return true;
}
