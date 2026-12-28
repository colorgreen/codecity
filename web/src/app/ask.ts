// "Zgłoś do Friday": gathers what the owner is looking at (project, PR of the turn, the selected object or the file he
// stands in, the class or function and its line) and opens the window (ui/askDialog.ts); in prod mode its server
// sends the request to Friday (`POST .../friday/dictation` -> Friday's `POST /api/dictations`).
import type { App } from './app';
import { ApiError, type AskResult } from '../data/source';
import { askChips, askTarget, type AskChip, type AskInput, type AskSource } from '../logic/ask';
import { readToken } from '../logic/prod';
import { openAskDialog } from '../ui/askDialog';

export class AskController {
  busy = false;

  constructor(private app: App) {}

  /** The project this window would send for: may it send at all (`ask_friday`, from the project list). */
  get projectAsk(): boolean | undefined { return this.app.projects.find((p) => p.key === this.app.key)?.askFriday; }

  /** What the owner is looking at now. */
  input(): AskInput {
    const app = this.app, idx = app.idx, x: AskInput = {};
    const p = app.projects.find((q) => q.key === app.key);
    if (p) x.project = { name: p.name, ref: p.ref, sha: p.sha || null };
    const t = app.turnCtl.turn;
    if (t && t.pr.source !== 'scenario') x.pr = { id: t.pr.id, number: t.pr.number, title: t.pr.title };
    if (!idx) return x;
    const fileOf = (bid: string | null | undefined) => idx.building(bid)?.path ?? null;
    const building = (bid: string) => {
      const b = idx.building(bid);
      if (b) x.building = { path: b.path, area: idx.area(b.areaId)?.path || idx.area(b.areaId)?.name || null, city: idx.cities.get(b.cityId)?.name ?? null };
      if (b && app.codeAt?.buildingId === b.id) x.symbol = { name: app.codeAt.name, line: app.codeAt.line };
    };
    // inside a building: that file and the lines lit in its code
    if (app.prefab.open && app.prefab.buildingId) {
      building(app.prefab.buildingId);
      if (app.prefab.focus) x.lines = { ...app.prefab.focus };
      return x;
    }
    const s = app.sel;
    if (!s) return x;
    switch (s.t) {
      case 'b': building(s.id); break;
      case 'a': {
        const a = idx.area(s.id);
        if (a) x.area = { path: a.path || a.name, city: idx.cities.get(a.cityId)?.name ?? null, buildings: a.buildings };
        break;
      }
      case 'g': {
        const g = idx.gates.get(s.id);
        if (g) x.gate = { name: g.name, endpoints: g.endpoints.length, file: fileOf(g.buildingId) };
        break;
      }
      case 'ep': {
        const e = idx.endpoints.get(s.id);
        if (e) x.endpoint = { method: e.ep.method, path: e.ep.path, fn: e.ep.function, file: fileOf(e.gate.buildingId) };
        break;
      }
      case 'r': {
        const r = idx.route(s.id), e = r && idx.endpoints.get(r.endpointId);
        if (e) x.endpoint = { method: e.ep.method, path: e.ep.path, fn: e.ep.function, file: fileOf(e.gate.buildingId) };
        const from = r && fileOf(r.fromBuildingId);
        if (from) x.caller = { file: from };
        break;
      }
      case 'sh': {
        const sh = idx.shapes.get(s.id);
        if (sh) x.shape = { name: sh.name, kind: { entity: 'encja', schema: 'schemat', type: 'typ' }[sh.kind] ?? sh.kind, file: sh.file, line: sh.line };
        break;
      }
      case 'fl': {
        const f = app.world?.flows.find((q) => q.id === s.id);
        const name = (aid: string | null, cid: string) => (aid ? idx.area(aid)?.path || idx.area(aid)?.name : null) ?? idx.cities.get(cid)?.name ?? cid;
        if (f) x.flow = { from: name(f.fromAreaId, f.fromCityId), to: name(f.toAreaId, f.toCityId) };
        break;
      }
      case 'ev': {
        const e = t?.events.find((q) => q.id === s.id);
        if (e) x.event = { title: e.title, file: e.file, line: e.line };
        break;
      }
      case 'ch': {
        const b = app.world?.buildings.find((q) => q.path === s.id);
        if (b) building(b.id);
        else x.building = { path: s.id, area: null, city: null };
        break;
      }
      default: break;
    }
    return x;
  }

  /** Open the window for what is selected now (Z, "Zgłoś do Friday" on the bar, the card, the inside view). */
  open(): void { openAskDialog(this.app, this, askChips(this.input())); }

  /** Send (prod mode on, the token kept in this browser). Errors are thrown with a Polish message. */
  async send(chips: AskChip[], transcript: string, source: AskSource, draft: boolean): Promise<AskResult> {
    const app = this.app, token = readToken(localStore());
    if (!app.source.prodAsk) throw new Error('Ten serwer nie przyjmuje zgłoszeń do Friday.');
    if (!token) { app.prod.forgetToken(); throw new Error('Brak tokenu trybu prod: włącz go ponownie.'); }
    this.busy = true;
    try {
      return await app.source.prodAsk(app.key, { transcript, source, draft, target: askTarget(chips) }, token);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'prod_token') { app.prod.forgetToken(); throw new Error('Zły token trybu prod: tryb wyłączony, włącz go ponownie.'); }
      throw e;
    } finally {
      this.busy = false;
      void app.prod.reloadStatus();
    }
  }
}

function localStore(): Storage | null { try { return window.localStorage; } catch { return null; } }
