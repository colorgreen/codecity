// The card of an expansion proposal (app/expand.ts): whether anything outside the estate moves, what happens in at most
// three lines, the colours of the outlines, accept or reject; the lists of annexes and shifted estates are folded.
import type { App } from '../../app/app';
import { h, plural } from '../dom';
import { toCss } from '../../logic/lens';
import { actions, button, group, more, reasons, verdict } from './brief';
import { annexOwner, annexesOf, isAnnex } from '../../logic/areas';
import { expandFacts, expandVerdict, EXPAND_COLORS, shiftText } from '../../logic/expand';
import type { Area } from '../../types';

export function expandCard(app: App): boolean {
  const ctl = app.expand, p = ctl.proposal, kicker = 'Rozbudowa osiedla';
  const back = button('Wróć do mapy', () => ctl.close());
  if (!p) {
    app.panel.show(kicker, ctl.name, ctl.error ? h('p', { class: 'split-error', role: 'alert' }, ctl.error)
      : h('p', { class: 'muted', role: 'status' }, 'Układam osiedle z aneksami i przeliczam drogi. To trwa kilka sekund.'), actions(back));
    return true;
  }
  const e = p.expansion, v = expandVerdict(e);
  const key = (color: number, text: string) => h('li', null, h('span', { class: 'sw', style: `background:${toCss(color)}` }), text);
  app.panel.show(kicker, e.name,
    verdict(v.text, v.tone),
    reasons(expandFacts(e)),
    h('ul', { class: 'by-kind' },
      key(EXPAND_COLORS.estate, 'rozbudowywane osiedle'),
      e.shifted.length ? key(EXPAND_COLORS.shifted, 'osiedla, które się przesuwają') : null,
      key(EXPAND_COLORS.annex, ctl.view === 'po' ? 'miejsca, które się zwalniają' : 'aneksy')),
    actions(button(ctl.applying ? 'Przebudowuję…' : 'Przyjmij rozbudowę', () => void ctl.accept(), { primary: true, disabled: ctl.applying, title: 'Zapisz ten układ na mapie' }),
      button('Odrzuć', () => ctl.close(), { disabled: ctl.applying, title: 'Mapa zostaje, jaka jest' })),
    h('p', { class: 'muted small' }, 'Zmienia się tylko mapa, nie kod. Przyjętej rozbudowy nie da się cofnąć.'),
    more(
      e.shifted.length ? group(`Przesuwane osiedla (${e.shifted.length})`, h('ul', { class: 'links' }, ...e.shifted.map((s) => h('li', null, s.name, h('span', { class: 'muted' }, ` · ${shiftText(s)}`))))) : null,
      e.subEstates.length ? group(`Nowe pod-osiedla (${e.subEstates.length})`, h('ul', { class: 'links' }, ...e.subEstates.map((s) => h('li', null, s.name)))) : null,
      group(`Aneksy (${e.annexes.length})`, h('ul', { class: 'links' }, ...e.annexes.map((a) => h('li', null, a.name, h('span', { class: 'muted' }, ` · ${a.files} ${plural(a.files, 'plik', 'pliki', 'plików')}`)))))));
  return true;
}

/** On an estate's card: what an annex is, and "Zaproponuj rozbudowę" where there is one (else nothing). */
export function expandAction(app: App, a: Area): [HTMLElement | null, HTMLElement | null] {
  const areas = app.world!.areas, annex = isAnnex(a);
  const owner = annex ? annexOwner(areas, a) : a;
  const list = owner ? annexesOf(areas, owner.id) : [];
  if (!owner || !list.length) return [null, null];
  const line = h('p', { class: 'muted small' }, annex ? `Aneks: w osiedlu ${owner.name} zabrakło miejsca, więc te pliki stoją osobno.`
    : `${list.length} ${plural(list.length, 'aneks stoi', 'aneksy stoją', 'aneksów stoi')} poza osiedlem, bo zabrakło w nim miejsca.`);
  const b = app.expand.available ? button('Zaproponuj rozbudowę', () => void app.expand.start(owner.id),
    { title: 'Pokaż, jak osiedle urośnie, żeby pomieścić aneksy, i co trzeba przesunąć. Mapa zmieni się dopiero, gdy to przyjmiesz.' }) : null;
  return [b, line];
}
