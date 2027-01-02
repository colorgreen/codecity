// Data source: the real HTTP API or the built-in fixture. Both speak the contract shapes.
import { normalizeChangeDetail, normalizeDetail, normalizePr, normalizeStreets, normalizeTurn, normalizeWorld, normalizeMove } from './normalize';
import { normalizeChronicle, normalizeDraft, normalizeInsights, normalizePlan } from './normalizeInsights';
import { normalizeWhatChanged, type Since, type WhatChanged } from '../logic/whatsnew';
import { normalizeRevision, type RevisionStatus } from './revision';
import { normalizeUseCase, normalizeUseCases, type UseCase } from '../logic/usecases';
import { normalizeSymbols, type SymbolIndex } from '../logic/search';
import { normalizeAssessList, normalizeAssessment, normalizeMarks, type Assessment, type AssessMark, type AssessList, type AssessRequest } from '../logic/assess';
import { normalizeSplitList, normalizeSplitPlan, type SplitList, type SplitPlan } from '../logic/split';
import { normalizeExpansion, type ExpansionProposal } from '../logic/expand';
import { normalizeFindings, type FileFindings, type FindingOrder } from '../logic/findings';
import { normalizeWork, type WorkItem } from '../logic/work';
import { normalizeOrders, type OrderList } from '../logic/orders';
import { normalizeStatus, normalizeTargets, type FridayTargets, type ProdStatus } from '../logic/prod';
import { normalizeConversation, type Conversation, type QuestionBody } from '../logic/questions';
import type { Action, BuildingDetail, ChangeDetail, Chronicle, Insights, IssueDraft, Phase, Plan, ProjectSummary, PrSort, PrSummary, RescanResult, SourceExcerpt, Street, StreetQuery, Turn, World, MoveResult } from '../types';

export class ApiError extends Error {
  constructor(public code: string, message: string, public status = 0) { super(message); }
}

export interface DataSource {
  mode: 'real' | 'fixture';
  projects(): Promise<ProjectSummary[]>;
  world(key: string): Promise<World>;
  building(key: string, id: string): Promise<BuildingDetail>;
  /** imports of a building or estate (both directions), or every import carrying a shape, routed and bundled */
  streets(key: string, q: StreetQuery): Promise<Street[]>;
  /** what changed on the map since a commit or in the last days (docs/contract.md "What changed since the last visit") */
  whatChanged?(key: string, since: Since): Promise<WhatChanged>;
  /** fixture sources cannot rescan */
  rescan?(key: string): Promise<RescanResult>;
  /** a window of `context` lines around `line`; `line` null: the file from its first line (the server caps it);
   *  `assessmentId`: the version that assessment read, not the map's */
  source(key: string, path: string, line: number | null, context?: number, assessmentId?: number): Promise<SourceExcerpt>;
  /** newest first, or with `sort = 'trouble'` trouble first, then rework */
  prs(key: string, withFindings: boolean, sort?: PrSort, onlyOpen?: boolean): Promise<PrSummary[]>;
  turn(key: string, prId: string): Promise<Turn>;
  decide(key: string, prId: string, eventId: string, action: Action | null): Promise<Turn>;
  phase(key: string, prId: string, phase: Phase): Promise<Turn>;
  reset(key: string, prId: string): Promise<Turn>;
  /** owner's view; null when the server does not offer it (older server): the feature stays hidden */
  insights?(key: string, days: number): Promise<Insights | null>;
  /** one refactor order for a ranked estate (a draft to copy; nothing is sent) */
  refactorDraft?(key: string, areaId: string): Promise<IssueDraft>;
  /** feedback on a stop of the walk; answers the refreshed insights */
  rateStop?(key: string, stopId: string, rating: 'useful' | 'noise' | null): Promise<Insights | null>;
  /** the land-use plan (flow rules); null when the server does not offer it */
  plan?(key: string): Promise<Plan | null>;
  setRule?(key: string, rule: { fromAreaId: string; toAreaId: string; verdict: 'allow' | 'forbid'; note: string }): Promise<Plan>;
  deleteRule?(key: string, id: string): Promise<Plan>;
  /** where the agents built, week by week; null when not offered */
  chronicle?(key: string, weeks: number): Promise<Chronicle | null>;
  /** move an estate by hand to a new minimum corner; the world must be fetched again afterwards */
  moveArea?(key: string, areaId: string, x: number, z: number): Promise<MoveResult>;
  /** give the area back to the planner (forget its manual position); the world must be fetched again afterwards */
  resetMove?(key: string, areaId: string): Promise<MoveResult>;
  /** how an estate would take its annexes in, with the town after it; nothing changes */
  expansion?(key: string, areaId: string): Promise<ExpansionProposal>;
  /** carry out the proposal made on the world `stamp` (409 `stale`: the map changed); the world must be fetched again */
  expandArea?(key: string, areaId: string, stamp: string): Promise<void>;
  /** the town after a pull request whose turn has `after` (a refactor proposal); 404 `no_after_world` otherwise */
  afterWorld?(key: string, prId: string): Promise<World>;
  /** what the change of one file in a PR does (the change card); a server without it answers 404 */
  change?(key: string, prId: string, path: string): Promise<ChangeDetail>;
  /** freshness of the project; with `after` and `wait` a long poll (the answer waits until the revision differs) */
  revision?(key: string, after?: number, wait?: number, signal?: AbortSignal): Promise<RevisionStatus>;
  /** where a story of the project's component previews is shown (a URL of the Storybook build, or a page of its own) */
  preview?(key: string, storyId: string): PreviewFrame;
  /** business processes traced from the code ("Procesy"), without their roads; null when the server has none */
  useCases?(key: string): Promise<UseCase[] | null>;
  /** classes, interfaces, functions and methods for the search; null when the server has none */
  symbols?(key: string): Promise<SymbolIndex | null>;
  /** one process with the roads of its steps; 404 `unknown_usecase` when the map changed */
  useCase?(key: string, id: string): Promise<UseCase>;
  /** prod mode (docs/contract.md "Prod mode"): availability, costs and the action history; null from an older server */
  prodStatus?(key: string): Promise<ProdStatus | null>;
  /** what Friday waits for on a PR right now (its open review decision, its newest code map) */
  prodTargets?(key: string, prId: string): Promise<FridayTargets>;
  /** check the token typed by the owner (nothing reaches Friday) */
  prodCheckToken?(key: string, token: string): Promise<{ ok: boolean; reason: string | null }>;
  /** one action carried out by Friday; the token goes in `X-Codecity-Token` */
  prodAct?(key: string, body: Record<string, unknown>, token: string): Promise<ProdResult>;
  /** "Zgłoś do Friday": the owner's request goes to Friday's `POST /api/dictations` (prod mode, the token) */
  prodAsk?(key: string, body: { transcript: string; source: 'speech' | 'text'; draft: boolean; target: string }, token: string): Promise<AskResult>;
  /** refactor assessments of a file (docs/contract.md "Refactor assessments"), one of them, and ordering one from Friday */
  assessments?(key: string, path: string): Promise<AssessList>;
  /** per assessed file of the map: how many proposals still wait for the owner (docs/contract.md) */
  /** questions about the code (docs/contract.md "Questions about the code"): the conversation about a place, and one more question */
  questions?(key: string, path: string | null, prId: string | null): Promise<Conversation>;
  askQuestion?(key: string, body: QuestionBody): Promise<void>;
  assessmentMarks?(key: string): Promise<AssessMark[]>;
  assessment?(key: string, id: number): Promise<Assessment>;
  assessOrder?(key: string, body: AssessRequest): Promise<number>;
  /** the estate split (docs/contract.md "Estate split"): the package plans of a directory, one plan with its versions,
   *  ordering a plan or a new version, the final order of its estates, and the town after it */
  splitList?(key: string, path: string): Promise<SplitList>;
  splitPlan?(key: string, id: string): Promise<SplitPlan>;
  splitOrder?(key: string, body: SplitOrder): Promise<string>;
  splitApprove?(key: string, id: string, body: { options: string[]; implement: boolean; note: string }): Promise<{ summary: string; issues: number[] }>;
  splitWorld?(key: string, id: string): Promise<World>;
  /** a file's findings: what the owner ignored, issues that name it; ignoring one, turning one into work (docs/contract.md "Findings of a file") */
  findings?(key: string, path: string): Promise<FileFindings>;
  ignoreFinding?(key: string, finding: string, ignored: boolean): Promise<void>;
  orderFinding?(key: string, body: FindingOrder): Promise<string>;
  /** the work ordered here on buildings and how far Friday got with it (docs/contract.md "Work on a building") */
  work?(key: string): Promise<WorkItem[]>;
  /** everything ordered from Friday here, with its outcome, and what the owner has looked at (docs/contract.md "Orders") */
  orders?(key: string): Promise<OrderList>;
  seenOrders?(key: string, items: { id: string; state: string }[]): Promise<void>;
}

export interface SplitOrder { kind: 'package'; path: string; refresh?: boolean; revise?: number; note?: string; estateNotes?: { estate: string; verdict: string; note?: string }[] }

export interface AskResult { ok: boolean; summary: string; guiUrl: string | null; item: { id: number | null; state: string | null } }

export interface ProdResult { ok: boolean; fridayStatus: number; summary: string; guiUrl: string | null }

/** What the "Podgląd" iframe shows: the Storybook build's page for a story, or (fixture mode) a page of its own. */
export type PreviewFrame = { src: string; srcdoc?: undefined } | { srcdoc: string; src?: undefined };

/** The Storybook page of one story (docs/contract.md, "Previews"): `/preview/{key}/iframe.html?id=<storyId>&viewMode=story`. */
export const previewSrc = (key: string, storyId: string, base = '') => `${base}preview/${enc(key)}/iframe.html?id=${enc(storyId)}&viewMode=story`;

/** Statuses that mean "this server has no such endpoint" rather than a failure worth reporting. */
export function isMissingEndpoint(e: unknown): boolean {
  return e instanceof ApiError && (e.status === 404 || e.status === 405 || e.status === 501);
}

const enc = encodeURIComponent;

async function call<T>(method: string, url: string, body?: unknown, signal?: AbortSignal, extra?: Record<string, string>): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method, signal,
      headers: body === undefined && !extra ? undefined : { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...extra },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError('network', 'Brak połączenia z serwerem Code City.');
  }
  let data: unknown = null;
  try { data = await res.json(); } catch { /* non-JSON body */ }
  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiError(err?.code ?? 'http_' + res.status, err?.message ?? `Błąd serwera (${res.status}).`, res.status);
  }
  return data as T;
}


export class HttpSource implements DataSource {
  mode = 'real' as const;
  constructor(private base = 'api') {}
  private p(key: string) { return `${this.base}/projects/${enc(key)}`; }
  projects() { return call<ProjectSummary[]>('GET', `${this.base}/projects`); }
  /** Worlds and buildings are normalised: an older server's kinds are mapped, a missing size is derived from w. */
  async moveArea(key: string, areaId: string, x: number, z: number) {
    return normalizeMove(await call('POST', `${this.p(key)}/areas/${enc(areaId)}/move`, { x, z }), { x: NaN, z: NaN });
  }
  async resetMove(key: string, areaId: string) {
    return normalizeMove(await call('DELETE', `${this.p(key)}/areas/${enc(areaId)}/move`), { x: NaN, z: NaN });
  }
  async expansion(key: string, areaId: string) {
    const r = await call<{ expansion: unknown; world: World }>('GET', `${this.p(key)}/areas/${enc(areaId)}/expansion`);
    return { expansion: normalizeExpansion(r.expansion), world: normalizeWorld(r.world) };
  }
  async expandArea(key: string, areaId: string, stamp: string) { await call('POST', `${this.p(key)}/areas/${enc(areaId)}/expansion`, { stamp }); }
  async world(key: string) { return normalizeWorld(await call<World>('GET', `${this.p(key)}/world`)); }
  async building(key: string, id: string) { return normalizeDetail(await call<BuildingDetail>('GET', `${this.p(key)}/building?id=${enc(id)}`)); }
  async streets(key: string, q: StreetQuery) {
    const [k, v] = Object.entries(q)[0] as [string, string];
    return normalizeStreets(await call<unknown>('GET', `${this.p(key)}/streets?${k}=${enc(v)}`));
  }
  async whatChanged(key: string, since: Since) {
    return normalizeWhatChanged(await call<unknown>('GET', `${this.p(key)}/changes?${'sha' in since ? 'since=' + enc(since.sha) : 'days=' + since.days}`));
  }
  async rescan(key: string): Promise<RescanResult> {
    const r = await call<Partial<RescanResult> | null>('POST', `${this.p(key)}/rescan`);
    return { sha: typeof r?.sha === 'string' ? r.sha : '', changed: r?.changed !== false };
  }
  source(key: string, path: string, line: number | null, context = 8, assessmentId?: number) {
    return call<SourceExcerpt>('GET', `${this.p(key)}/source?path=${enc(path)}${line === null ? '' : `&line=${line}&context=${context}`}${assessmentId ? '&assessmentId=' + assessmentId : ''}`);
  }
  async prs(key: string, withFindings: boolean, sort: PrSort = 'new', onlyOpen = false) {
    const list = await call<unknown>('GET', `${this.p(key)}/prs?limit=200${withFindings ? '&withFindings=1' : ''}${sort === 'trouble' ? '&sort=trouble' : ''}${onlyOpen ? '&state=open' : ''}`);
    return (Array.isArray(list) ? list : []).map((p) => normalizePr(p as Record<string, unknown>));
  }
  async turn(key: string, prId: string) { return normalizeTurn(await call<Turn>('GET', `${this.p(key)}/prs/${enc(prId)}/turn`)); }
  async decide(key: string, prId: string, eventId: string, action: Action | null) {
    return normalizeTurn(await call<Turn>('POST', `${this.p(key)}/prs/${enc(prId)}/decisions`, { eventId, action }));
  }
  async phase(key: string, prId: string, phase: Phase) { return normalizeTurn(await call<Turn>('POST', `${this.p(key)}/prs/${enc(prId)}/phase`, { phase })); }
  async reset(key: string, prId: string) { return normalizeTurn(await call<Turn>('POST', `${this.p(key)}/prs/${enc(prId)}/reset`)); }
  async insights(key: string, days: number): Promise<Insights | null> {
    try {
      return normalizeInsights(await call<unknown>('GET', `${this.p(key)}/insights?days=${days}`));
    } catch (e) {
      if (isMissingEndpoint(e)) return null;
      throw e;
    }
  }
  async rateStop(key: string, stopId: string, rating: 'useful' | 'noise' | null) {
    return normalizeInsights(await call<unknown>('POST', `${this.p(key)}/tour/${enc(stopId)}/rating`, { rating }));
  }
  async plan(key: string): Promise<Plan | null> {
    try { return normalizePlan(await call<unknown>('GET', `${this.p(key)}/plan`)); } catch (e) { if (isMissingEndpoint(e)) return null; throw e; }
  }
  async setRule(key: string, rule: { fromAreaId: string; toAreaId: string; verdict: 'allow' | 'forbid'; note: string }) {
    return normalizePlan(await call<unknown>('PUT', `${this.p(key)}/plan/rules`, rule));
  }
  async deleteRule(key: string, id: string) { return normalizePlan(await call<unknown>('DELETE', `${this.p(key)}/plan/rules/${enc(id)}`)); }
  async chronicle(key: string, weeks: number): Promise<Chronicle | null> {
    try { return normalizeChronicle(await call<unknown>('GET', `${this.p(key)}/chronicle?weeks=${weeks}`)); } catch (e) { if (isMissingEndpoint(e)) return null; throw e; }
  }
  async change(key: string, prId: string, path: string) {
    return normalizeChangeDetail(await call<unknown>('GET', `${this.p(key)}/prs/${enc(prId)}/change?path=${enc(path)}`), path);
  }
  async useCases(key: string): Promise<UseCase[] | null> {
    try { return normalizeUseCases(await call<unknown>('GET', `${this.p(key)}/usecases`)); } catch (e) { if (isMissingEndpoint(e)) return null; throw e; }
  }
  async symbols(key: string): Promise<SymbolIndex | null> {
    try { return normalizeSymbols(await call<unknown>('GET', `${this.p(key)}/symbols`)); } catch (e) { if (isMissingEndpoint(e)) return null; throw e; }
  }
  async useCase(key: string, id: string): Promise<UseCase> {
    const u = normalizeUseCase(await call<unknown>('GET', `${this.p(key)}/usecases/${enc(id)}`));
    if (!u) throw new ApiError('bad_usecase', 'Serwer zwrócił pusty proces.');
    return u;
  }
  async afterWorld(key: string, prId: string) { return normalizeWorld(await call<World>('GET', `${this.p(key)}/prs/${enc(prId)}/world`)); }
  async revision(key: string, after?: number, wait?: number, signal?: AbortSignal): Promise<RevisionStatus> {
    const q = after !== undefined && wait ? `?after=${after}&wait=${wait}` : '';
    return normalizeRevision(await call<unknown>('GET', `${this.p(key)}/revision${q}`, undefined, signal));
  }
  preview(key: string, storyId: string): PreviewFrame { return { src: previewSrc(key, storyId, this.base.replace(/api\/?$/, '')) }; }
  async prodStatus(key: string): Promise<ProdStatus | null> {
    try { return normalizeStatus(await call<unknown>('GET', `${this.p(key)}/friday/actions`)); } catch (e) { if (isMissingEndpoint(e)) return null; throw e; }
  }
  async prodTargets(key: string, prId: string): Promise<FridayTargets> {
    return normalizeTargets(await call<unknown>('GET', `${this.p(key)}/prs/${enc(prId)}/friday`), prId);
  }
  async prodCheckToken(key: string, token: string) {
    const r = await call<{ ok?: boolean; reason?: string | null }>('POST', `${this.p(key)}/friday/token`, {}, undefined, { 'X-Codecity-Token': token });
    return { ok: r?.ok === true, reason: r?.reason ?? null };
  }
  async prodAct(key: string, body: Record<string, unknown>, token: string): Promise<ProdResult> {
    const r = await call<Partial<ProdResult> | null>('POST', `${this.p(key)}/friday/actions`, body, undefined, { 'X-Codecity-Token': token });
    return { ok: r?.ok === true, fridayStatus: Number(r?.fridayStatus) || 0, summary: String(r?.summary ?? ''), guiUrl: r?.guiUrl ?? null };
  }
  async prodAsk(key: string, body: { transcript: string; source: 'speech' | 'text'; draft: boolean; target: string }, token: string): Promise<AskResult> {
    const r = await call<{ ok?: boolean; summary?: string; guiUrl?: string | null; item?: { id?: unknown; state?: unknown } } | null>(
      'POST', `${this.p(key)}/friday/dictation`, body, undefined, { 'X-Codecity-Token': token });
    const id = Number(r?.item?.id);
    return { ok: r?.ok === true, summary: String(r?.summary ?? ''), guiUrl: r?.guiUrl ?? null,
      item: { id: Number.isFinite(id) && r?.item?.id !== null ? id : null, state: typeof r?.item?.state === 'string' ? r.item.state : null } };
  }
  async assessments(key: string, path: string) { return normalizeAssessList(await call<unknown>('GET', `${this.p(key)}/assessments?path=${enc(path)}`)); }
  async questions(key: string, path: string | null, prId: string | null) {
    return normalizeConversation(await call<unknown>('GET', `${this.p(key)}/questions?${[path ? 'path=' + enc(path) : '', prId ? 'prId=' + enc(prId) : ''].filter(Boolean).join('&')}`));
  }
  async askQuestion(key: string, body: QuestionBody) { await call('POST', `${this.p(key)}/questions`, body, undefined, { 'X-Codecity-Assess': '1' }); }
  async assessmentMarks(key: string) { return normalizeMarks(await call<unknown>('GET', `${this.p(key)}/assessment-marks`)); }
  async assessment(key: string, id: number) { return normalizeAssessment(await call<unknown>('GET', `${this.p(key)}/assessments/${id}`)); }
  async findings(key: string, path: string) { return normalizeFindings(await call<unknown>('GET', `${this.p(key)}/findings?path=${enc(path)}`)); }
  async work(key: string) { return normalizeWork(await call<unknown>('GET', `${this.p(key)}/work`)); }
  async orders(key: string) { return normalizeOrders(await call<unknown>('GET', `${this.p(key)}/orders`)); }
  async seenOrders(key: string, items: { id: string; state: string }[]) { await call('PUT', `${this.p(key)}/orders/seen`, { items }); }
  async ignoreFinding(key: string, finding: string, ignored: boolean) { await call('PUT', `${this.p(key)}/findings/ignored`, { key: finding, ignored }); }
  async orderFinding(key: string, body: FindingOrder) {
    return (await call<{ summary: string }>('POST', `${this.p(key)}/findings/orders`, body, undefined, { 'X-Codecity-Assess': '1' })).summary;
  }
  async assessOrder(key: string, body: AssessRequest) {
    return (await call<{ id: number }>('POST', `${this.p(key)}/assessments`, body, undefined, { 'X-Codecity-Assess': '1' })).id;
  }
  async splitList(key: string, path: string) { return normalizeSplitList(await call<unknown>('GET', `${this.p(key)}/assessments?path=${enc(path)}`)); }
  async splitPlan(key: string, id: string) { return normalizeSplitPlan(await call<unknown>('GET', `${this.p(key)}/assessments/${enc(id)}`)); }
  async splitOrder(key: string, body: SplitOrder) {
    return String((await call<{ id: number }>('POST', `${this.p(key)}/assessments`, body, undefined, { 'X-Codecity-Assess': '1' })).id);
  }
  async splitApprove(key: string, id: string, body: { options: string[]; implement: boolean; note: string }) {
    const r = await call<{ summary?: string; issues?: number[] }>('POST', `${this.p(key)}/assessments/${enc(id)}/orders`, body, undefined, { 'X-Codecity-Assess': '1' });
    return { summary: String(r?.summary ?? ''), issues: Array.isArray(r?.issues) ? r.issues : [] };
  }
  async splitWorld(key: string, id: string) { return normalizeWorld(await call<World>('GET', `${this.p(key)}/assessments/${enc(id)}/world`)); }
  async refactorDraft(key: string, areaId: string): Promise<IssueDraft> {
    const d = normalizeDraft(await call<unknown>('GET', `${this.p(key)}/areas/${enc(areaId)}/refactor-draft`), areaId);
    if (!d) throw new ApiError('bad_draft', 'Serwer zwrócił pusty szkic.');
    return d;
  }
}

/** True when the API answers /api/health within a short timeout. */
export async function apiHealthy(base = 'api', timeoutMs = 2500): Promise<boolean> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(`${base}/health`, { signal: ctl.signal });
    if (!res.ok) return false;
    const data = (await res.json()) as { ok?: boolean };
    return !!data.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
