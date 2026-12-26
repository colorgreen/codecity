// Rules of the turn, mirrored from the contract. Used by fixture mode; the server enforces the same.
import type { Action, Phase, Turn, TurnSummary } from '../types';

export const PHASES: Phase[] = ['build', 'inspect', 'result', 'accepted'];

export class RuleError extends Error {
  constructor(public code: string, message: string) { super(message); }
}

/** Events that need a decision before the turn can end (everything not refuted). */
export function needsDecision(turn: Pick<Turn, 'events'>): string[] {
  return turn.events.filter((e) => e.verdict !== 'refuted').map((e) => e.id);
}

export function summarize(turn: Pick<Turn, 'events' | 'decisions'>): TurnSummary {
  const vals = Object.values(turn.decisions);
  const count = (a: Action) => vals.filter((v) => v === a).length;
  const open = needsDecision(turn).filter((id) => !turn.decisions[id]).length;
  return { fixed: count('fix'), deferred: count('defer'), accepted: count('accept'), open, crewsUsed: count('fix') };
}

export function crewsLeft(turn: Pick<Turn, 'budget' | 'decisions'>): number {
  const used = Object.values(turn.decisions).filter((v) => v === 'fix').length;
  return Math.max(0, turn.budget.crews - used);
}

export function canFinish(turn: Pick<Turn, 'events' | 'decisions'>): boolean {
  return needsDecision(turn).every((id) => !!turn.decisions[id]);
}

function withSummary(t: Turn): Turn {
  return { ...t, summary: summarize(t) };
}

export function decide(turn: Turn, eventId: string, action: Action | null): Turn {
  if (!turn.events.some((e) => e.id === eventId)) throw new RuleError('not_found', 'Nie ma takiego zdarzenia.');
  if (turn.phase === 'result' || turn.phase === 'accepted') {
    throw new RuleError('phase', 'Tura jest zakończona: decyzji nie można już zmienić.');
  }
  const decisions = { ...turn.decisions };
  if (action === null) {
    delete decisions[eventId];
  } else {
    if (action === 'fix' && decisions[eventId] !== 'fix' && crewsLeft(turn) <= 0) {
      throw new RuleError('no_crews', `Brak wolnych ekip (limit ${turn.budget.crews}).`);
    }
    decisions[eventId] = action;
  }
  return withSummary({ ...turn, decisions });
}

export function setPhase(turn: Turn, phase: Phase): Turn {
  const from = PHASES.indexOf(turn.phase);
  const to = PHASES.indexOf(phase);
  if (to < 0) throw new RuleError('bad_phase', 'Nieznany etap.');
  if (to === from) return turn;
  if (to !== from + 1) throw new RuleError('bad_phase', 'Etapy idą po kolei: budowa, inspekcja, po rundzie, odebrane.');
  if (phase === 'result' && !canFinish(turn)) {
    throw new RuleError('undecided', 'Każde zgłoszenie (poza obalonymi) musi mieć decyzję.');
  }
  return withSummary({ ...turn, phase });
}

export function reset(turn: Turn): Turn {
  return withSummary({ ...turn, decisions: {}, phase: 'build' });
}
