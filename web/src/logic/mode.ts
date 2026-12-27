// Two maps of one town on the same roads (docs/contract.md, "Two maps of one town"): the plan (dependencies: who
// cannot work without whom), the default, and the traffic ("Ruch": where data moves, read from the code). A pull
// request is a change of the plan, so a turn always shows the plan. Pure, no DOM.

export type MapMode = 'plan' | 'ruch';

export const MODES: MapMode[] = ['plan', 'ruch'];
/** Keyboard shortcut that switches the mode. */
export const MODE_KEY = 't';

export const MODE_INFO: Record<MapMode, { label: string; title: string }> = {
  plan: { label: 'Plan', title: 'Plan miasta: zależności, kto bez kogo nie zadziała (T)' },
  ruch: { label: 'Ruch', title: 'Ruch: którędy jadą dane, odczytane z kodu (T)' },
};

/** The mode of a URL query (`mode=ruch`); anything else is the plan. */
export function modeOf(search: string | URLSearchParams): MapMode {
  const q = typeof search === 'string' ? new URLSearchParams(search) : search;
  return q.get('mode') === 'ruch' ? 'ruch' : 'plan';
}

/** Write the mode into a query: the plan is the default and leaves no trace. */
export function setModeParam(q: URLSearchParams, mode: MapMode): URLSearchParams {
  if (mode === 'ruch') q.set('mode', 'ruch'); else q.delete('mode');
  return q;
}

/** The mode the map shows: a turn always shows the plan (a PR changes the plan), whatever was chosen. */
export function shownMode(chosen: MapMode, inTurn: boolean): MapMode {
  return inTurn ? 'plan' : chosen;
}

export const otherMode = (m: MapMode): MapMode => (m === 'plan' ? 'ruch' : 'plan');

/** The honesty note of the traffic mode: derived from the code, not measured. */
/** The one line shown on the map in Ruch (dismissable); the full text is in the help. */
export const RUCH_NOTE_SHORT = 'Możliwy ruch odczytany z kodu, nie pomiar';
export const RUCH_NOTE = 'Trasy odczytane z kodu: to możliwy ruch, nie pomiar. Liczby to miejsca w kodzie, nie obciążenie; pomiar przyjdzie z telemetrią (OTLP).';
