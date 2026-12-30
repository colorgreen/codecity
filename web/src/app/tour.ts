// The walk ("Obchód") in the app: a view (app/nav.ts) with the context bar. It flies to each stop's subject with its
// surroundings, dims the rest, switches on the overlay the stop needs (flows and the offending streets for a flow,
// scaffolding for a site), docks the stop card, runs the stop's actions and records the owner's judgement. A PR opened
// from a stop or a free look pauses the walk; the bar's back step ("‹ Obchód", "Wróć do obchodu") resumes it at the
// same stop, "← Mapa" ends it and brings the map back as it was.
import type { Stop, StopAction } from '../types';
import type { App } from './app';
import type { Sel } from './state';
import { TourMachine } from '../logic/tour';
import type { BarContent } from './nav';
import { h, toast } from '../ui/dom';
import { icon } from '../ui/icons';
import { endCard, stopCard, type TourCallbacks } from '../ui/tourCard';
import { anchorsOf, flyToBox, homeView } from './camera';
import { swipeOf } from '../logic/layout';
import { mainCluster } from '../logic/insights';

export class TourController {
  m = new TourMachine();
  el: HTMLElement;
  /** the owner opened the stop's card in the side panel (decision) */
  panelWanted = false;
  private note = { value: '' };
  private flownTo = '';

  constructor(root: HTMLElement, private app: App) {
    this.el = h('section', { class: 'tour-card', hidden: true, 'aria-label': 'Obchód', 'aria-live': 'polite' });
    root.append(this.el);
    this.swipe();
    // the walk's keys win over the camera's arrows while the card is up
    window.addEventListener('keydown', (e) => this.key(e), true);
    app.nav.register('tour', {
      bar: () => this.bar(),
      backLabel: 'Obchód',
      exit: () => this.quit(),
      // a PR opened from a stop waits on top of the walk; its back step resumes the walk at the same stop
      suspend: () => { this.m.pause('turn'); this.panelWanted = false; document.body.classList.remove('touring'); this.render(); },
      resume: () => this.back2walk(),
    });
  }

  /** The context bar of the walk: where it stands; a paused walk offers the way back to it. */
  private bar(): BarContent {
    const m = this.m;
    if (m.phase === 'look') {
      return { label: 'Obchód', text: 'wstrzymany: rozglądasz się po mapie',
        controls: [h('button', { class: 'btn small primary', type: 'button', 'data-k': 'tour-back', title: 'Wróć do przystanku obchodu (O)', onclick: () => this.back2walk() },
          h('span', { class: 'ico-wrap', html: icon('walk') }), 'Wróć do obchodu')] };
    }
    if (m.phase === 'end') return { label: 'Obchód', text: 'koniec obchodu' };
    const s = m.current;
    return { label: 'Obchód', text: s ? `przystanek ${m.index + 1} z ${m.stops.length} · ${s.title}` : '' };
  }

  /** Touch: a horizontal swipe on the stop card goes to the next stop (left, "Dalej" without a rating) or back (right). */
  private swipe(): void {
    // touch events, not pointer events: the browser cancels the pointer as soon as it starts panning the card's own scroll
    let st: { x: number; y: number; t: number; id: number } | null = null;
    this.el.addEventListener('touchstart', (e) => {
      const t = e.changedTouches[0];
      if (e.touches.length > 1 || !t || (e.target as Element).closest('input, textarea, select')) { st = null; return; }
      st = { x: t.clientX, y: t.clientY, t: performance.now(), id: t.identifier };
    }, { passive: true });
    this.el.addEventListener('touchend', (e) => {
      const t = st && Array.from(e.changedTouches).find((x) => x.identifier === st!.id);
      if (!st || !t) return;
      const dir = swipeOf(t.clientX - st.x, t.clientY - st.y, performance.now() - st.t);
      st = null;
      if (!dir || !this.m.walking && this.m.phase !== 'end') return;
      // a swipe is not a tap on the button under the finger
      const swallow = (c: Event) => { c.stopImmediatePropagation(); c.preventDefault(); };
      this.el.addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => this.el.removeEventListener('click', swallow, { capture: true }), 400);
      if (dir === 'next' && this.m.walking) void this.judge('skip');
      else if (dir === 'back' && (this.m.index > 0 || this.m.phase === 'end')) { this.m.back(); this.enter(); }
    }, { passive: true });
    this.el.addEventListener('touchcancel', () => { st = null; });
  }

  get active(): boolean { return this.m.active; }
  get walking(): boolean { return this.m.walking || this.m.phase === 'end'; }
  /** cards in the side panel stay closed while the stop card speaks, unless the owner asked for one */
  get hidesCards(): boolean { return this.walking && !this.panelWanted; }
  get stop(): Stop | null { return this.m.walking ? this.m.current : null; }

  /** The walk takes Escape (app/escape.ts) while it speaks; a paused walk (a look around, a PR) leaves it to the map. */
  get escOpen(): boolean { return this.active && !this.m.paused && this.app.nav.is('tour'); }
  /** Escape in the walk: the card the owner asked for closes first, then the walk ends. */
  escape(): void {
    if (this.panelWanted) { this.panelWanted = false; this.app.sync(); return; }
    this.leave();
  }

  noteRule(flowId: string, verdict: 'allow' | 'forbid' | 'undo'): void { if (this.active) { this.m.noteRule(flowId, verdict); this.render(); } }
  noteDraft(areaId: string): void { if (this.active) this.m.noteDraft(areaId); }

  start(): void {
    const ins = this.app.insights.data;
    if (!ins || this.app.prefab.open) return;
    // the view first: the map as it is (the mode, the layers, the camera) comes back when the walk ends
    this.app.nav.enter('tour', null);
    // the walk is about the plan (tangles, dependencies to decide): it runs on the plan map
    if (this.app.mode !== 'plan') { this.app.mode = 'plan'; this.app.follow = null; }
    // without "Jakość kodu" the walk is only the owner's steps (decisions, PRs in trouble): logic/mapLayers.ts
    this.m.start(this.app.walkStops());
    this.enter();
  }

  /** "Zacznij od nowa" on the end screen: the walk again from its first stop, with today's stops. */
  restart(): void { this.start(); }

  /** Toggle from the button and the O key: start, or come back to a paused walk. */
  toggle(): void {
    if (this.m.paused) { this.back2walk(); return; }
    if (this.active) { this.leave(); return; }
    if (!this.app.walkStops().length) { toast('Nic nie czeka. Mapa jest czysta.'); return; }
    this.start();
  }

  /** End the walk (its key, the end card's "Wróć do mapy"): the map comes back as it was before it. */
  leave(): void { if (this.active) this.app.nav.close('tour'); }

  /** The walk leaves the map (the navigation brings the map back; no redraw here). */
  private quit(): void {
    this.m.leave();
    this.panelWanted = false;
    this.app.flowStreets = null;
    document.body.classList.remove('touring');
    this.render();
  }

  /** Fresh insights during the walk: keep the stops, take the ratings. */
  onInsights(): void { if (this.active && this.app.insights.data) this.m.syncRatings(this.app.insights.data.tour); }

  private back2walk(): void {
    // a PR opened from a stop is closed first (its own exit); then the walk goes on at the same stop
    if (this.m.phase === 'turn' && this.app.nav.is('pr')) { this.app.nav.back(); return; }
    this.m.resume();
    this.enter();
  }

  private enter(): void {
    this.panelWanted = false;
    this.note.value = '';
    this.flownTo = '';
    document.body.classList.toggle('touring', this.walking);
    this.showStop();
  }

  /** Select the stop's subject (the scene highlights and dims from the selection), render the card, fly. */
  private showStop(): void {
    const app = this.app, s = this.stop;
    if (s) {
      const sel = this.subject(s);
      app.flowStreets = null;
      if (sel) {
        app.select(sel, false);
        if (sel.t === 'fl' && app.world!.flows.find((f) => f.id === sel.id)?.imports) app.showFlowStreets(sel.id);
      } else { app.sel = null; app.sync(); }
    } else if (this.m.phase === 'end') {
      app.sel = null;
      app.flowStreets = null;
      app.sync();
    }
    this.render();
    // fly once the card has its height (the free part of the screen depends on it)
    requestAnimationFrame(() => this.fly());
  }

  /** The selection that stands for a stop's subject. */
  subject(s: Stop): Sel | null {
    const ins = this.app.insights, idx = this.app.idx!;
    if (s.kind === 'flow' && s.flowId && this.app.world!.flows.some((f) => f.id === s.flowId)) return { t: 'fl', id: s.flowId };
    if (s.kind === 'decision' && s.decisionId && ins.decisions.has(s.decisionId)) return { t: 'dec', id: s.decisionId };
    if (s.prId && (s.kind === 'site' || s.kind === 'agent-trouble') && ins.sites.has(s.prId)) return { t: 'site', id: s.prId };
    if (s.areaId && idx.area(s.areaId)) return { t: 'a', id: s.areaId };
    if (s.buildingId && idx.building(s.buildingId)) return { t: 'b', id: s.buildingId };
    return null;
  }

  /** Frame the subject with its surroundings. */
  private fly(): void {
    const app = this.app, s = this.stop;
    if (!s) {
      // the end screen: the whole land again
      if (this.m.phase === 'end' && this.flownTo !== 'end') { this.flownTo = 'end'; app.stage.rig.flyTo(homeView(app), app.reduced); app.stage.wake(); }
      return;
    }
    const sel = this.subject(s);
    if (!sel) return;
    const key = s.id + '|' + this.m.index;
    if (key === this.flownTo) return;
    this.flownTo = key;
    let pts = anchorsOf(app, sel);
    // a site or an agents' trouble whose PR touches many estates: frame the estate with most of its buildings
    if (sel.t === 'site') {
      const st = app.insights.sites.get(sel.id), idx = app.idx!;
      const bs = (st?.buildingIds ?? []).map((id) => idx.building(id)).filter((b): b is NonNullable<typeof b> => !!b);
      // an estate: the ranked one the building belongs to, else the level under its district
      const estate = (aid: string) => app.insights.estateOfArea(aid)?.areaId ?? (() => { const c = idx.tree.chain(aid); return (c[1] ?? c[0])?.id ?? aid; })();
      const main = mainCluster(bs, (b) => estate(b.areaId));
      if (main && main.groups > 1) {
        const a = idx.area(main.key);
        pts = a ? [{ x: a.rect.x, z: a.rect.z }, { x: a.rect.x + a.rect.w, z: a.rect.z + a.rect.d }]
          : main.items.flatMap((b) => [{ x: b.x, z: b.z }, { x: b.x + b.w, z: b.z + b.d }]);
      }
    }
    if (!pts.length) return;
    let x0 = Math.min(...pts.map((p) => p.x)), x1 = Math.max(...pts.map((p) => p.x));
    let z0 = Math.min(...pts.map((p) => p.z)), z1 = Math.max(...pts.map((p) => p.z));
    // the subject and its surroundings: a margin of about a third of its size
    const pad = Math.max(12, Math.max(x1 - x0, z1 - z0) * (sel.t === 'fl' ? 0.15 : 0.35));
    x0 -= pad; x1 += pad; z0 -= pad; z1 += pad;
    flyToBox(app, x0, z0, x1, z1, sel.t === 'a' ? 55 : sel.t === 'b' ? 45 : 70);
  }

  render(): void {
    const app = this.app, m = this.m;
    const show = this.walking && !!app.world && app.nav.is('tour');
    this.el.hidden = !show;
    document.body.classList.toggle('touring', show);
    if (!show) return;
    const cb: TourCallbacks = {
      action: (a, s) => void this.action(a, s),
      judge: (j) => void this.judge(j),
      back: () => { m.back(); this.enter(); },
      goTo: (i) => { m.goTo(i); this.enter(); },
      leave: () => this.leave(),
      undoRule: (s) => { const f = app.world!.flows.find((x) => x.id === s.flowId); if (f) void app.plan.undo(f); },
      note: this.note,
    };
    const focusIn = this.el.contains(document.activeElement) && (document.activeElement as HTMLElement).tagName === 'INPUT';
    if (focusIn) return; // do not rebuild under the owner's typing
    this.el.classList.toggle('end', m.phase === 'end');
    this.el.replaceChildren(m.phase === 'end' ? endCard(app, m, () => this.leave(), () => this.enter(), () => this.restart()) : stopCard(app, m, cb));
  }

  private async judge(j: 'useful' | 'noise' | 'skip'): Promise<void> {
    const s = this.m.judge(j);
    if (!s) return;
    this.enter();
    if (j === 'skip' || !this.app.source.rateStop) return;
    try {
      const ins = await this.app.source.rateStop(this.app.key, s.id, j);
      this.app.insights.replace(ins);
      this.render();
    } catch (e) {
      toast('Nie udało się zapisać oceny: ' + ((e as Error).message ?? e), 'error');
    }
  }

  private async action(a: StopAction, s: Stop): Promise<void> {
    const app = this.app;
    switch (a) {
      case 'open-decision':
        if (!s.decisionId || !app.insights.decisions.has(s.decisionId)) { toast('Ta decyzja jest już rozstrzygnięta.'); return; }
        this.panelWanted = true;
        app.select({ t: 'dec', id: s.decisionId }, false);
        this.render();
        return;
      case 'open-turn': {
        const pr = s.prId ?? (s.decisionId ? app.insights.decisions.get(s.decisionId)?.prId : null);
        if (!pr) return;
        // the review opens over the walk (app/nav.ts): the walk waits at this stop
        try { await app.turnCtl.open(pr); } catch (e) { toast('Nie udało się otworzyć przeglądu PR-a: ' + ((e as Error).message ?? e), 'error'); }
        return;
      }
      case 'order-refactor': {
        const area = s.areaId ?? (s.flowId ? app.world!.flows.find((f) => f.id === s.flowId)?.fromAreaId : null);
        if (area) app.orderRefactor(area);
        return;
      }
      case 'allow-flow': case 'forbid-flow': {
        const f = app.world!.flows.find((x) => x.id === s.flowId);
        if (f) await app.plan.decide(f, a === 'allow-flow' ? 'allow' : 'forbid', this.note.value);
        this.note.value = '';
        this.render();
        return;
      }
      case 'look':
        this.m.pause('look');
        document.body.classList.remove('touring');
        this.render();
        app.sync();
        return;
    }
  }

  private key(e: KeyboardEvent): void {
    if (!this.active || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target as HTMLElement | null;
    const typing = !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
    if (document.querySelector('.modal-back')) return;
    const k = e.key.toLowerCase();
    if (this.m.paused) {
      if (k === 'o' && !typing) { e.preventDefault(); e.stopImmediatePropagation(); this.back2walk(); }
      return;
    }
    if (typing) return;
    const stop = () => { e.preventDefault(); e.stopImmediatePropagation(); };
    // Escape belongs to the app's Escape stack (app/escape.ts): the card over a stop first, then the walk
    if (this.m.phase === 'end') {
      if (k === 'arrowleft') { stop(); this.m.back(); this.enter(); }
      else if (k === 'enter' || k === 'o') { stop(); this.leave(); }
      return;
    }
    if (k === 'arrowright' || k === ' ') { stop(); void this.judge('skip'); }
    else if (k === 'arrowleft') { stop(); if (this.m.index > 0) { this.m.back(); this.enter(); } }
    else if (k === 'u') { stop(); void this.judge('useful'); }
    else if (k === 'n') { stop(); void this.judge('noise'); }
    else if (k === 'o') { stop(); this.leave(); }
  }
}
