// The review of a pull request as one plain page (docs/contract.md, "Pull requests: the review"): what the one primary
// button does now, why it waits, the line after sending, the status line, and the client driving the server's turn
// phases underneath (build → inspect → result → accepted stay the server's API; the owner never sees them). No DOM.
import type { Action, Phase, Site, Turn } from '../types';
import type { ProdPlan } from './prod';
import { needsDecision } from './turnRules';
import { plural } from './plural';

/** The decisions of a finding as the owner reads them. */
export const DECISION_LABEL: Record<Action, string> = { fix: 'Popraw', defer: 'Odłóż', accept: 'Przyjmij' };
/** What each one means, one line (the row's tooltip, the finding's card). */
export const DECISION_WHY: Record<Action, string> = {
  fix: 'Agent poprawi to w tym PR-ze (jedna runda poprawek).',
  defer: 'Nie teraz: zostaje do zrobienia później.',
  accept: 'Tak zostaje: ryzyko przyjęte.',
};

/** Where the review is: decisions open to change, decisions saved (or sent), the review closed (the code map approved). */
export type ReviewStage = 'open' | 'saved' | 'closed';
export function stageOf(phase: Phase): ReviewStage {
  return phase === 'result' ? 'saved' : phase === 'accepted' ? 'closed' : 'open';
}

/** Findings that need a decision and have none yet. */
export function undecided(t: Pick<Turn, 'events' | 'decisions'>): number {
  return needsDecision(t).filter((id) => !t.decisions[id]).length;
}

/** "Popraw" is limited by the configured rounds of fixes (`budget.crews`, default 3): the row's tooltip says so. */
export function fixLimitReached(t: Pick<Turn, 'budget' | 'decisions'>, eventId: string): boolean {
  if (t.decisions[eventId] === 'fix') return false;
  return Object.values(t.decisions).filter((d) => d === 'fix').length >= t.budget.crews;
}
export function fixLimitText(n: number): string {
  return `Najwyżej ${n} ${plural(n, 'uwaga', 'uwagi', 'uwag')} do poprawy w jednym przeglądzie (jedna runda poprawek agenta).`;
}

/** The one primary button of the review: its label says what happens; disabled with the reason beside it. */
export interface Primary { action: 'save' | 'approve'; label: string; enabled: boolean; why: string | null; friday: boolean }

export function primaryAction(t: Pick<Turn, 'events' | 'decisions' | 'phase'>, o: { prodOn: boolean; finish: ProdPlan | null; accept: ProdPlan | null; busy: boolean }): Primary | null {
  const stage = stageOf(t.phase);
  if (stage === 'closed') return null;
  if (stage === 'saved') {
    // only prod mode has a next step: the code map's approval in Friday (or its review with the reactions)
    const step = o.prodOn ? o.accept?.steps[0] : undefined;
    if (!step) return null;
    const label = step.title.startsWith('Wyślij') ? 'Wyślij recenzję mapy kodu do Friday' : 'Zatwierdź mapę kodu w Friday';
    return { action: 'approve', label, enabled: !o.busy, why: o.busy ? 'Trwa wysyłanie…' : null, friday: true };
  }
  const friday = o.prodOn && !!o.finish?.steps.length;
  const label = friday ? 'Wyślij decyzje do Friday' : 'Zapisz decyzje';
  const open = undecided(t);
  const need = needsDecision(t).length;
  let why: string | null = null;
  if (o.busy) why = 'Trwa zapisywanie…';
  else if (open) why = `Zdecyduj jeszcze o ${open} ${plural(open, 'uwadze', 'uwagach', 'uwagach')}.`;
  // code smells never need a decision: one taken on them (with "Jakość kodu") is still something to save
  else if (!need && !friday && !Object.keys(t.decisions).length) why = 'Nie ma uwag do decyzji: nic do zapisania.';
  return { action: 'save', label, enabled: !why, why, friday };
}

/** "2 do poprawy, 1 odłożona, 0 przyjętych" */
export function decisionCounts(t: Pick<Turn, 'decisions'>): string {
  const v = Object.values(t.decisions);
  const n = (a: Action) => v.filter((x) => x === a).length;
  const f = n('fix'), d = n('defer'), a = n('accept');
  return `${f} do poprawy, ${d} ${plural(d, 'odłożona', 'odłożone', 'odłożonych')}, ${a} ${plural(a, 'przyjęta', 'przyjęte', 'przyjętych')}`;
}

/** Where the decisions went in this session (null: not known, e.g. after a reload). */
export type SentTo = 'friday' | 'local' | null;

/** The line after sending: the outcome in the same view (no separate result screens). Null while decisions are open. */
export function outcomeLine(t: Pick<Turn, 'decisions' | 'phase'>, sent: SentTo, approved: SentTo = null): string | null {
  const stage = stageOf(t.phase);
  if (stage === 'open') return null;
  const where = sent === 'friday' ? 'Decyzje wysłane do Friday' : sent === 'local' ? 'Decyzje zapisane tylko w Code City' : 'Decyzje zapisane';
  const line = `${where}: ${decisionCounts(t)}.`;
  if (stage === 'closed') return line + (approved === 'friday' ? ' Mapa kodu zatwierdzona w Friday.' : ' Przegląd zamknięty.');
  return line;
}

/** The note under the button in prod mode: does it reach Friday, and if not, why. */
export function prodNote(prodOn: boolean, stage: ReviewStage, finish: ProdPlan | null, accept: ProdPlan | null): string | null {
  if (!prodOn) return 'Tryb prod wyłączony: decyzje zapisują się tylko w Code City.';
  if (stage === 'open') return finish?.steps.length ? 'Przed wysłaniem zobaczysz, co dokładnie zrobi Friday, i potwierdzisz.'
    : `${finish?.localReason ?? 'Friday nie czeka teraz na decyzje o uwagach z recenzji tego PR.'} Decyzje zostaną tylko tutaj.`;
  if (stage === 'saved') return accept?.steps.length ? null : accept?.localReason ?? null;
  return null;
}

// -- the status line ------------------------------------------------------------------------------------------------

export interface StatusFact { text: string; tone: 'bad' | 'warn' | 'ok' | 'info' }

const VERDICT_PL: Record<string, StatusFact> = {
  take: { text: 'Recenzja: do przyjęcia', tone: 'ok' },
  'take-fix': { text: 'Recenzja: do przyjęcia po poprawce', tone: 'warn' },
  hold: { text: 'Recenzja: wstrzymany', tone: 'bad' },
  approved: { text: 'Recenzja: zatwierdzony', tone: 'ok' },
  changes_requested: { text: 'Recenzja: do poprawy', tone: 'warn' },
  commented: { text: 'Recenzja: skomentowany', tone: 'info' },
};

/** CI, the review's verdict and whether it merges, as far as the data says (nothing is guessed). */
export function statusFacts(pr: { verdict: string | null; source?: string }, review: { verdict: string } | null, site: Pick<Site, 'status' | 'ciState' | 'draft'> | null): StatusFact[] {
  const out: StatusFact[] = [];
  if (pr.source === 'scenario') out.push({ text: 'PR hipotetyczny (scenariusz)', tone: 'info' });
  const ci = site?.ciState?.toLowerCase() ?? null;
  if (site?.status === 'ci-failing' || (ci && /fail|error/.test(ci))) out.push({ text: 'CI nie przechodzi', tone: 'bad' });
  else if (ci === 'success' || ci === 'passed' || ci === 'green') out.push({ text: 'CI zielone', tone: 'ok' });
  else if (ci) out.push({ text: `CI: ${ci}`, tone: 'info' });
  const v = review?.verdict ?? pr.verdict;
  if (v) out.push(VERDICT_PL[v] ?? { text: `Recenzja: ${v}`, tone: 'info' });
  if (site?.status === 'conflict') out.push({ text: 'Konflikt z gałęzią bazową', tone: 'bad' });
  if (site?.status === 'waiting-owner') out.push({ text: 'Friday czeka na Ciebie', tone: 'warn' });
  if (site?.draft) out.push({ text: 'Szkic', tone: 'info' });
  return out;
}

// -- the client drives the server's phases --------------------------------------------------------------------------

/** The turn calls of the data source for one PR. */
export interface ReviewApi {
  decide(eventId: string, action: Action | null): Promise<Turn>;
  phase(phase: Phase): Promise<Turn>;
  reset(): Promise<Turn>;
}

/** "Zapisz decyzje": the server's phases in order up to `result` (its rules check that nothing is undecided). */
export async function saveDecisions(api: ReviewApi, t: Turn): Promise<Turn> {
  let cur = t;
  if (cur.phase === 'build') cur = await api.phase('inspect');
  if (cur.phase === 'inspect') cur = await api.phase('result');
  return cur;
}

/** "Zmień decyzje": back to open decisions, keeping the ones made (the server's reset clears them, so they are set again). */
export async function reopenDecisions(api: ReviewApi, t: Turn): Promise<Turn> {
  const keep = { ...t.decisions };
  let cur = await api.reset();
  for (const [id, a] of Object.entries(keep)) if (cur.events.some((e) => e.id === id)) cur = await api.decide(id, a);
  return cur;
}
