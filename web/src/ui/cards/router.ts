// Chooses the card for the current selection (or the turn overview when nothing is selected).
import type { App } from '../../app/app';
import { buildingCard } from './building';
import { gateCard } from './gate';
import { bridgeCard } from './bridge';
import { resourceCard } from './resource';
import { waybillCard } from './waybill';
import { shapeCard } from './shape';
import { areaCard } from './area';
import { streetCard } from './street';
import { flowCard } from './flow';
import { trafficCard } from './traffic';
import { eventCard, smellCard } from './event';
import { groupCard, overviewCard, stepCard } from './turnCards';
import { decisionCard, siteCard } from './insight';
import { planDependencyCard } from './planDependency';
import { changeCard } from './change';
import { useCasesCard } from './usecase';

export function showCard(app: App): void {
  const s = app.sel, p = app.panel, t = app.turnCtl.turn;
  // the walk's stop card speaks for the stop; the side panel opens only when the owner asks for a card
  if (app.tour.hidesCards) { p.hide(); return; }
  if (s) {
    const ok = s.t === 'b' ? buildingCard(app, s.id)
      : s.t === 'g' ? gateCard(app, s.id, null)
      : s.t === 'br' ? bridgeCard(app, s.id)
      : s.t === 'rs' ? resourceCard(app, s.id)
        : s.t === 'ep' ? gateCard(app, app.idx!.endpoints.get(s.id)?.gate.id ?? '', s.id)
          : s.t === 'r' ? waybillCard(app, s.id)
            : s.t === 'sh' ? shapeCard(app, s.id)
              : s.t === 'a' ? areaCard(app, s.id)
                : s.t === 'st' ? streetCard(app, s.id, s.ids)
                : s.t === 'fl' ? flowCard(app, s.id)
                : s.t === 'tr' ? trafficCard(app, s.id)
                : s.t === 'ev' ? eventCard(app, s.id)
                  : s.t === 'sm' ? smellCard(app, s.id)
                  : s.t === 'dec' ? decisionCard(app, s.id)
                  : s.t === 'site' ? siteCard(app, s.id)
                  : s.t === 'pd' ? planDependencyCard(app, s.id)
                  : s.t === 'ch' ? changeCard(app, s.id)
                    : groupCard(app, s.ids ?? []);
    if (!ok) { p.show('Brak', 'Nie znaleziono obiektu', null); }
    return;
  }
  if (app.usecases.open && !t && useCasesCard(app)) return;
  if (t && !app.turnCtl.panelDismissed) {
    // on phones the turn cards start as a minimised sheet so the construction site stays visible
    p.startMin = app.compact;
    if (t.phase === 'build') stepCard(app);
    else overviewCard(app);
    return;
  }
  p.hide();
}
