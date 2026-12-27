// The walk ("Obchód") as a small state machine, pure: the stops are a snapshot taken at the start (insights that
// refresh meanwhile do not move the stops under the owner's feet), one current stop, pauses for a free look or for a
// PR's turn (both resume at the same stop), the owner's judgement per stop, and a log of what the walk achieved.
import type { Stop, StopKind } from '../types';

export type TourPhase = 'off' | 'walk' | 'look' | 'turn' | 'end';
export type Judgement = 'useful' | 'noise' | 'skip';

export interface TourLog {
  rules: { flowId: string; verdict: 'allow' | 'forbid' | 'undo' }[];
  /** estates whose refactor order was copied */
  drafts: string[];
  judged: Record<string, Judgement>;
}

export const STOP_KIND_LABEL: Record<StopKind, string> = {
  decision: 'Decyzja czeka', site: 'Plac budowy', 'critical-area': 'Osiedle do uwagi', flow: 'Zależność do decyzji',
  'agent-trouble': 'Agenci utknęli', 'spot-check': 'Kontrola wyrywkowa',
};
export const SPOT_CHECK_WHY = 'Losowa kontrola osiedla, które wygląda dobrze — żeby zieleń nie usypiała.';

export class TourMachine {
  stops: Stop[] = [];
  index = 0;
  phase: TourPhase = 'off';
  log: TourLog = { rules: [], drafts: [], judged: {} };

  get active(): boolean { return this.phase !== 'off'; }
  /** the stop card is on screen */
  get walking(): boolean { return this.phase === 'walk'; }
  get paused(): boolean { return this.phase === 'look' || this.phase === 'turn'; }
  get current(): Stop | null { return this.phase === 'walk' || this.paused ? this.stops[this.index] ?? null : null; }

  start(stops: Stop[]): void {
    this.stops = stops.map((s) => ({ ...s, actions: [...s.actions] }));
    this.index = 0;
    this.log = { rules: [], drafts: [], judged: {} };
    this.phase = this.stops.length ? 'walk' : 'end';
  }

  goTo(i: number): void {
    if (!this.stops.length) return;
    this.index = Math.max(0, Math.min(this.stops.length - 1, i));
    this.phase = 'walk';
  }

  next(): void {
    if (this.phase === 'end' || this.phase === 'off') return;
    if (this.index < this.stops.length - 1) { this.index++; this.phase = 'walk'; } else this.phase = 'end';
  }

  back(): void {
    if (!this.stops.length || this.phase === 'off') return;
    if (this.phase === 'end') { this.index = this.stops.length - 1; this.phase = 'walk'; return; }
    this.index = Math.max(0, this.index - 1);
    this.phase = 'walk';
  }

  /** The owner's judgement of the current stop; moves on. Returns the stop judged (for the server call). */
  judge(j: Judgement): Stop | null {
    const s = this.current;
    if (!s || this.phase !== 'walk') return null;
    this.log.judged[s.id] = j;
    if (j !== 'skip') s.rating = j;
    this.next();
    return s;
  }

  /** Free look or a PR's turn: the card goes away, the walk waits at the same stop. */
  pause(kind: 'look' | 'turn'): void { if (this.phase === 'walk' || this.paused) this.phase = kind; }
  resume(): void { if (this.paused) this.phase = 'walk'; }
  leave(): void { this.phase = 'off'; }

  noteRule(flowId: string, verdict: 'allow' | 'forbid' | 'undo'): void { this.log.rules.push({ flowId, verdict }); }
  noteDraft(areaId: string): void { if (!this.log.drafts.includes(areaId)) this.log.drafts.push(areaId); }

  /** Ratings that came back from the server (the snapshot keeps its order and stops). */
  syncRatings(fresh: Stop[]): void {
    const by = new Map(fresh.map((s) => [s.id, s.rating]));
    for (const s of this.stops) if (by.has(s.id)) s.rating = by.get(s.id) ?? null;
  }

  /**
   * What the walk achieved. A stop counts by its rating (given now, or earlier and kept); "Dalej" without a rating and
   * stops never reached are `unrated` ("bez oceny") — going on is not a judgement.
   */
  summary(): { useful: number; noise: number; unrated: number; unseen: number; rules: number; drafts: number } {
    const rating = (s: Stop) => { const j = this.log.judged[s.id]; return j === 'useful' || j === 'noise' ? j : s.rating ?? null; };
    const r = this.stops.map(rating);
    const rules = new Map<string, string>();
    for (const x of this.log.rules) rules.set(x.flowId, x.verdict);
    return {
      useful: r.filter((x) => x === 'useful').length, noise: r.filter((x) => x === 'noise').length, unrated: r.filter((x) => !x).length,
      unseen: this.stops.filter((s) => !this.log.judged[s.id]).length,
      rules: [...rules.values()].filter((v) => v !== 'undo').length, drafts: this.log.drafts.length,
    };
  }
}

/** "Trafność obchodu: 4 z 5" (all time), or null before the first rating. */
export function hitRate(stats: { rated: number; useful: number } | null | undefined): string | null {
  if (!stats || stats.rated <= 0) return null;
  return `Trafność obchodu: ${stats.useful} z ${stats.rated}`;
}

/** The end screen's line about the ratings: "Oceniono 4 z 6 przystanków (przydatne 3, szum 1, bez oceny 2)". */
export function ratedLine(sm: { useful: number; noise: number; unrated: number }, total: number): string {
  const rated = sm.useful + sm.noise;
  return `Oceniono ${rated} z ${total} ${total === 1 ? 'przystanku' : 'przystanków'} (przydatne ${sm.useful}, szum ${sm.noise}${sm.unrated ? `, bez oceny ${sm.unrated}` : ''})`;
}

/** Rough length of a walk in minutes for the invitation: about 0.8 min a stop, at least 1. */
export function walkMinutes(n: number): number { return Math.max(1, Math.round(n * 0.8)); }
