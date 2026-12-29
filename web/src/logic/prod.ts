// Prod mode (docs/contract.md, "Prod mode: actions executed by Friday"): availability of the switch, the token kept in
// the browser, the frame, and what each click would make Friday do (the confirmation texts). No DOM here.
import type { Action, IssueDraft, OwnerDecision, Turn, TurnEvent } from '../types';

export type ProdKind = 'review-answer' | 'decision-answer' | 'codemap-reaction' | 'codemap-approve' | 'new-item' | 'assess-order' | 'finding';
export interface ProdHistoryItem { id: number; at: string; kind: string; target: string; fridayStatus: number | null; ok: boolean; summary: string }
export interface ProdStatus {
  available: boolean; reason: string | null; guiUrl: string | null; costs: Record<string, number>; history: ProdHistoryItem[];
  /** Friday's project (app) name, null when unknown; "Zgłoś do Friday": whether it may send, why not, discreet project */
  app?: string | null; ask?: { enabled: boolean; reason: string | null; blocked: boolean } | null;
}
export interface FridayReview { decisionId: number; question: string; options: { key: string; label: string }[]; headSha: string | null; reviewId: number | null; matches: boolean; reason: string | null; guiUrl: string | null }
export interface FridayCodeMap { id: number; state: string; headSha: string; current: boolean; open: boolean; approved: boolean; drafts: number; guiUrl: string | null }
export interface FridayTargets {
  available: boolean; reason: string | null; prId: string;
  review: FridayReview | null; reviewReason: string | null;
  codeMap: FridayCodeMap | null; costs: Record<string, number>; guiUrl: string | null;
}
/** One request Code City's server sends to Friday, with what the owner is told before he confirms it. */
export interface ProdStep { kind: ProdKind; body: Record<string, unknown>; title: string; effect: string; cost: string | null; link: string | null }
/** What a click does in prod mode: the steps for Friday (empty: it stays in Code City, `localReason` says why). */
export interface ProdPlan { title: string; steps: ProdStep[]; localReason: string | null }

export const PROD_OFF_TIP = 'Tryb prod wyłączony w konfiguracji';
export const PROD_LABEL = 'PROD: akcje idą do Friday';
export const LOCAL_ONLY = 'tylko w Code City';
export const NOT_WAITING = 'Friday nie czeka teraz na decyzję w tym PR.';
export const NOTE_OFF = 'Decyzje zapisują się tylko tutaj, nie trafiają do Friday.';
/** Code City's choice for a code map finding as Friday's reaction: a remont later is an issue, accepted is ignored. */
export const REACTION: Record<Action, 'fix' | 'issue' | 'ignore'> = { fix: 'fix', defer: 'issue', accept: 'ignore' };
const REACTION_PL: Record<string, string> = { fix: 'popraw', issue: 'zgłoś jako issue', ignore: 'ignoruj' };

const money = (n: number) => '$' + (n < 10 ? n.toFixed(2) : n.toFixed(0));
/** "średnio $0.16 za fixup (z historii Friday)" or null when Friday has no runs of that stage. */
export function costText(costs: Record<string, number> | undefined, stage: string, what = stage): string | null {
  const v = costs?.[stage];
  return typeof v === 'number' && Number.isFinite(v) ? `Koszt modelu: średnio ${money(v)} za ${what} (rzeczywiste przebiegi w Friday).` : null;
}

// -- availability, token, frame ------------------------------------------------------------------------------------
export function availability(status: ProdStatus | null): { enabled: boolean; tip: string } {
  if (!status) return { enabled: false, tip: PROD_OFF_TIP };
  if (!status.available) return { enabled: false, tip: status.reason || PROD_OFF_TIP };
  return { enabled: true, tip: 'Tryb prod: wybrane akcje wykona Friday (każda po potwierdzeniu)' };
}

export interface KV { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void }
export const TOKEN_KEY = 'codecity:prod-token';
export const ON_KEY = 'codecity:prod-on';
const safe = <T>(f: () => T, d: T): T => { try { return f(); } catch { return d; } };
export const readToken = (s: KV | null): string | null => (s ? safe(() => s.getItem(TOKEN_KEY), null) : null) || null;
export function saveToken(s: KV | null, token: string): void { const t = token.trim(); if (s && t) safe(() => s.setItem(TOKEN_KEY, t), undefined); }
export function dropToken(s: KV | null): void { if (s) safe(() => s.removeItem(TOKEN_KEY), undefined); }
/** Whether the switch was on in this tab (session storage: a new tab starts with prod mode off). */
export const readOn = (s: KV | null): boolean => (s ? safe(() => s.getItem(ON_KEY), null) : null) === '1';
export function saveOn(s: KV | null, on: boolean): void { if (s) safe(() => (on ? s.setItem(ON_KEY, '1') : s.removeItem(ON_KEY)), undefined); }

/** The red frame and its label around the viewport while prod mode is on. */
export function frame(on: boolean): { cls: string | null; label: string | null } {
  return on ? { cls: 'prod-on', label: PROD_LABEL } : { cls: null, label: null };
}

/** The note in the turn bar: where the decisions of this turn go (after "Zakończ turę": where the acceptance goes). */
export function turnNote(on: boolean, finish: ProdPlan | null, accept: ProdPlan | null = null): string {
  if (!on) return NOTE_OFF;
  if (accept) return accept.steps.length ? `Tryb prod: „Odbierz budowę” wyśle do Friday: ${accept.steps[0].title} (po potwierdzeniu).`
    : `Tryb prod: ${accept.localReason ?? NOT_WAITING} Odbiór zostaje tylko tutaj.`;
  if (finish && finish.steps.length) return 'Tryb prod: „Zakończ turę” wyśle decyzje do Friday (po potwierdzeniu). Do tego czasu zapisują się tylko tutaj.';
  return `Tryb prod: ${finish?.localReason ?? NOT_WAITING} Decyzje tej tury zostają tylko tutaj.`;
}

// -- the turn -----------------------------------------------------------------------------------------------------
const reviewIndex = (e: TurnEvent): number | null => { const m = /^r\d+-(\d+)$/.exec(e.id); return e.source === 'review' && m ? Number(m[1]) : null; };

/** "Zakończ turę": the review findings chosen for a fix answer Friday's open review decision (`fix` with them, or
 *  `ignore` when none was chosen); each decided code map finding becomes a reaction (a draft until "Odbierz budowę"). */
export function finishPlan(turn: Turn, t: FridayTargets | null): ProdPlan {
  const title = 'Zakończ turę';
  if (!t || !t.available) return { title, steps: [], localReason: t?.reason ?? PROD_OFF_TIP };
  const steps: ProdStep[] = [];
  const n = turn.pr.number !== null ? '#' + turn.pr.number : turn.pr.id;
  let reason: string | null = t.reviewReason ?? null;
  if (t.review && t.review.matches) {
    const fixes = turn.events.filter((e) => e.source === 'review' && turn.decisions[e.id] === 'fix' && reviewIndex(e) !== null);
    const label = (k: string) => t.review!.options.find((o) => o.key === k)?.label ?? k;
    if (fixes.length) {
      steps.push({ kind: 'review-answer', body: { prId: turn.pr.id, eventIds: fixes.map((e) => e.id) },
        title: `Odpowiedź na pytanie Friday #${t.review.decisionId}: „${label('fix')}”, ${fixes.length} ${fixes.length === 1 ? 'uwaga' : fixes.length < 5 ? 'uwagi' : 'uwag'}`,
        effect: `Fixer Friday poprawi wybrane uwagi i wypchnie commit na gałąź PR-a ${n}: ${fixes.map((e) => e.title).slice(0, 3).join('; ')}${fixes.length > 3 ? '…' : ''}. Pozostałe uwagi zostaną bez poprawki.`,
        cost: costText(t.costs, 'fixup', 'rundę poprawek (fixup)') ?? (turn.budget.avgFixupUsd !== null ? `Koszt modelu: średnio ${money(turn.budget.avgFixupUsd)} za rundę poprawek.` : null),
        link: t.review.guiUrl });
    } else {
      steps.push({ kind: 'review-answer', body: { prId: turn.pr.id, eventIds: [] },
        title: `Odpowiedź na pytanie Friday #${t.review.decisionId}: „${label('ignore')}”`,
        effect: `Friday zamknie pytanie bez poprawek; PR ${n} nie dostanie commitów od fixera, dalej zajmujesz się nim sam.`,
        cost: 'Bez kosztu modelu.', link: t.review.guiUrl });
    }
    reason = null;
  }
  const cm = t.codeMap;
  const mapEvents = turn.events.filter((e) => e.source === 'codemap' && e.codeMap && turn.decisions[e.id] && !e.codeMap.sent);
  if (mapEvents.length && cm && cm.current && cm.open && cm.state === 'done') {
    for (const e of mapEvents) {
      if (e.codeMap!.id !== cm.id) continue;
      const action = REACTION[turn.decisions[e.id]];
      steps.push({ kind: 'codemap-reaction', body: { codeMapId: cm.id, finding: e.codeMap!.finding, action },
        title: `Mapa kodu #${cm.id}, uwaga „${e.title}”: ${REACTION_PL[action]}`,
        effect: 'Szkic reakcji w mapie kodu Friday: nic się jeszcze nie dzieje, Friday wyśle go dopiero przy „Odbierz budowę”.',
        cost: 'Bez kosztu modelu (na razie).', link: cm.guiUrl });
    }
  } else if (mapEvents.length && !steps.length) {
    reason = !cm ? 'Friday nie ma mapy kodu tego PR-a.' : !cm.current ? 'Mapa kodu w Friday dotyczy starszego commita.' : 'Mapa kodu w Friday nie przyjmuje teraz reakcji.';
  }
  return { title, steps, localReason: steps.length ? null : reason ?? NOT_WAITING };
}

/** "Odbierz budowę": the PR's newest code map is approved (with waiting drafts: the map's review is sent). */
export function acceptPlan(turn: Turn, t: FridayTargets | null): ProdPlan {
  const title = 'Odbierz budowę';
  if (!t || !t.available) return { title, steps: [], localReason: t?.reason ?? PROD_OFF_TIP };
  const cm = t.codeMap;
  if (!cm) return { title, steps: [], localReason: 'Ten PR nie ma mapy kodu w Friday: odbiór zostaje tutaj.' };
  if (cm.state !== 'done') return { title, steps: [], localReason: 'Mapa kodu w Friday jeszcze się liczy.' };
  if (!cm.current) return { title, steps: [], localReason: 'Mapa kodu w Friday dotyczy starszego commita: poczekaj na nową.' };
  if (!cm.open) return { title, steps: [], localReason: 'PR nie jest otwarty.' };
  if (cm.approved && !cm.drafts) return { title, steps: [], localReason: 'Mapa kodu tego commita jest już zatwierdzona w Friday.' };
  const n = turn.pr.number !== null ? '#' + turn.pr.number : turn.pr.id;
  const step: ProdStep = cm.drafts
    ? { kind: 'codemap-approve', body: { prId: turn.pr.id }, title: `Wyślij recenzję mapy kodu #${cm.id} (${cm.drafts} ${cm.drafts === 1 ? 'reakcja' : cm.drafts < 5 ? 'reakcje' : 'reakcji'})`,
      effect: `Friday wyśle reakcje: poprawki jedną rundą fixup (commit na gałęzi PR-a ${n}), „zgłoś jako issue” do kolejki (issue na GitHubie założy runner); bez poprawek zatwierdzi mapę i zwolni bramkę „Mapa kodu”.`,
      cost: costText(t.costs, 'fixup', 'rundę poprawek (fixup), jeśli są poprawki'), link: cm.guiUrl }
    : { kind: 'codemap-approve', body: { prId: turn.pr.id }, title: `Zatwierdź mapę kodu #${cm.id}`,
      effect: `Friday zatwierdzi mapę bieżącego commita i zwolni bramkę „Mapa kodu” PR-a ${n}: PR może przejść dalej do merge'a według reguł Friday.`,
      cost: 'Bez kosztu modelu.', link: cm.guiUrl };
  return { title, steps: [step], localReason: null };
}

// -- the owner's view ---------------------------------------------------------------------------------------------
const STAGE_OF_KIND: Record<string, [string, string]> = {
  review: ['fixup', 'rundę poprawek (fixup)'], fix: ['fixup', 'rundę poprawek (fixup)'], postmerge: ['fixup', 'rundę poprawek (fixup)'],
  implement: ['implement', 'implementację'], conflict: ['conflicts', 'rozwiązanie konfliktu'],
};
const PASSIVE = /^(ignore|no|skip|leave|close|reject|withdraw|later|nie)$/i;

/** "Czeka na Ciebie": one of the decision's options as Friday's answer. */
export function decisionPlan(d: OwnerDecision, key: string, s: ProdStatus | null): ProdPlan {
  const title = 'Odpowiedź w Friday';
  if (!s?.available) return { title, steps: [], localReason: s?.reason ?? PROD_OFF_TIP };
  const opt = d.options.find((o) => o.key === key);
  if (!opt) return { title, steps: [], localReason: 'Nie ma takiej odpowiedzi.' };
  const stage = STAGE_OF_KIND[d.kind];
  const cost = PASSIVE.test(key) ? 'Bez kosztu modelu (odpowiedź niczego nie zleca agentom).'
    : stage ? costText(s.costs, stage[0], stage[1]) ?? null : 'Koszt zależy od tego, co ta odpowiedź zleci agentom.';
  const extra = d.kind === 'review' && key === 'fix' ? ' Bez wyboru uwag fixer weźmie wszystkie, które uzna za do poprawy (wybór uwag: otwórz turę PR-a).' : '';
  return { title, localReason: null, steps: [{ kind: 'decision-answer', body: { decisionId: d.id, option: key },
    title: `Decyzja #${d.id}: „${opt.label}”`,
    effect: `Friday zapisze Twoją odpowiedź na „${d.question}” i wykona ją runner w najbliższym cyklu${d.prNumber !== null ? ` (PR #${d.prNumber})` : ''}.${extra}`,
    cost, link: s.guiUrl }] };
}

/** "Zleć refaktor": the estate's order as a new item in Friday's queue (an issue on GitHub). */
export function refactorPlan(areaId: string, areaName: string, draft: IssueDraft | null, s: ProdStatus | null): ProdPlan {
  const title = 'Zleć refaktor w Friday';
  if (!s?.available) return { title, steps: [], localReason: s?.reason ?? PROD_OFF_TIP };
  const comps = draft?.components.length ? `, komponenty: ${draft.components.join(', ')}` : '';
  return { title, localReason: null, steps: [{ kind: 'new-item', body: { areaId },
    title: `Nowe zgłoszenie: ${draft?.title ?? 'refaktor osiedla ' + areaName}`,
    effect: `Friday doda zgłoszenie (typ ${draft?.type ?? 'improvement'}${comps}) do kolejki, a runner założy z niego issue na GitHubie. Treść jest ta sama co w szkicu powyżej.`,
    cost: [`Teraz bez kosztu modelu.`, costText(s.costs, 'implement', 'implementację, jeśli agent je potem weźmie')].filter(Boolean).join(' '),
    link: s.guiUrl ? s.guiUrl.replace(/\/decisions$/, '/items') : null }] };
}

// -- normalisation of the server's answers ---------------------------------------------------------------------------
type Loose = Record<string, unknown>;
const obj = (v: unknown): Loose => (v && typeof v === 'object' ? (v as Loose) : {});
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const costs = (v: unknown): Record<string, number> => Object.fromEntries(Object.entries(obj(v)).filter(([, x]) => typeof x === 'number' && Number.isFinite(x))) as Record<string, number>;

export function normalizeStatus(v: unknown): ProdStatus | null {
  if (!v || typeof v !== 'object') return null;
  const s = obj(v);
  const ask = s.ask && typeof s.ask === 'object' ? obj(s.ask) : null;
  return { available: s.available === true, reason: str(s.reason), guiUrl: str(s.guiUrl), costs: costs(s.costs), app: str(s.app),
    ask: ask ? { enabled: ask.enabled === true, reason: str(ask.reason), blocked: ask.blocked === true } : null,
    history: (Array.isArray(s.history) ? s.history : []).map((x) => { const h = obj(x); return { id: Number(h.id) || 0, at: str(h.at) ?? '', kind: str(h.kind) ?? '', target: str(h.target) ?? '',
      fridayStatus: typeof h.fridayStatus === 'number' ? h.fridayStatus : null, ok: h.ok === true, summary: str(h.summary) ?? '' }; }) };
}

export function normalizeTargets(v: unknown, prId: string): FridayTargets {
  const t = obj(v), r = t.review ? obj(t.review) : null, m = t.codeMap ? obj(t.codeMap) : null;
  return {
    available: t.available === true, reason: str(t.reason), prId, reviewReason: str(t.reviewReason), costs: costs(t.costs), guiUrl: str(t.guiUrl),
    review: r ? { decisionId: Number(r.decisionId), question: str(r.question) ?? '', options: (Array.isArray(r.options) ? r.options : []).map((o) => ({ key: String(obj(o).key), label: String(obj(o).label) })),
      headSha: str(r.headSha), reviewId: typeof r.reviewId === 'number' ? r.reviewId : null, matches: r.matches === true, reason: str(r.reason), guiUrl: str(r.guiUrl) } : null,
    codeMap: m ? { id: Number(m.id), state: str(m.state) ?? '', headSha: str(m.headSha) ?? '', current: m.current === true, open: m.open === true,
      approved: m.approved === true, drafts: Number(m.drafts) || 0, guiUrl: str(m.guiUrl) } : null,
  };
}

/** Polish names of the kinds in "Historia akcji". */
export const KIND_PL: Record<string, string> = {
  'review-answer': 'odpowiedź na recenzję', 'decision-answer': 'odpowiedź na decyzję', 'codemap-reaction': 'reakcja w mapie kodu',
  'codemap-approve': 'odbiór mapy kodu', 'new-item': 'nowe zgłoszenie', dictation: 'zgłoszenie do Friday',
  assessment: 'ocena refaktoru', 'assess-order': 'refaktor z oceny',
};

/** The line under the decision buttons of a finding in prod mode: does this choice reach Friday, and as what. */
export function eventHint(e: TurnEvent, t: FridayTargets | null): string {
  if (e.source === 'review' && t?.review?.matches) return 'Tryb prod: „Wyślij ekipę” trafi do Friday jako uwaga do poprawki przy „Zakończ turę”; „Odłóż” i „Przyjmij” są dla Friday odpowiedzią „Zostaw”.';
  if (e.source === 'codemap' && e.codeMap?.sent) return `Friday ma już reakcję „${REACTION_PL[e.codeMap.sent] ?? e.codeMap.sent}” na tę uwagę: ten wybór zostaje ${LOCAL_ONLY}.`;
  if (e.source === 'codemap' && e.codeMap && t?.codeMap && t.codeMap.id === e.codeMap.id && t.codeMap.current)
    return 'Tryb prod: przy „Zakończ turę” Friday dostanie reakcję w mapie kodu: ekipa = popraw, remont = zgłoś jako issue, przyjmij = ignoruj.';
  return `Tryb prod: ten wybór zostaje ${LOCAL_ONLY} (Friday nie czeka na niego).`;
}
