// Prod mode in the screen: the "Tryb prod" checkbox in the camera corner (on phones a row of the "⋯" menu), the red
// frame with "PROD: akcje idą do Friday" (a click opens "Historia akcji"), the token dialog and the confirmation of
// every action sent to Friday.
import type { ProdController } from '../app/prod';
import { h } from './dom';
import { icon } from './icons';
import { trackPopover } from './popovers';
import { escStack } from '../logic/escape';
import { frame, KIND_PL, LOCAL_ONLY, type ProdPlan } from '../logic/prod';

export class ProdUi {
  switchEl: HTMLLabelElement;
  private box: HTMLInputElement;
  private frameEl: HTMLElement;
  private label: HTMLButtonElement;
  private pop: HTMLElement;
  private untrack: (() => void) | null = null;
  /** shown in the token dialog after a refused token */
  tokenError: string | null = null;

  constructor(root: HTMLElement, private ctl: ProdController) {
    this.box = h('input', { type: 'checkbox', 'aria-label': 'Tryb prod', onchange: () => void ctl.toggle(this.box.checked) });
    this.switchEl = h('label', { class: 'btn view prod-switch' }, this.box, h('span', null, 'Tryb prod'));
    this.label = h('button', { class: 'prod-label', type: 'button', title: 'Historia akcji wysłanych do Friday', 'aria-haspopup': 'dialog',
      onclick: () => this.toggleHistory() }, h('span', { class: 'prod-dot', 'aria-hidden': 'true' }), 'PROD: akcje idą do Friday');
    this.frameEl = h('div', { class: 'prod-frame', hidden: true, 'aria-hidden': 'true' });
    this.pop = h('div', { class: 'popover prod-pop', hidden: true, role: 'dialog', 'aria-label': 'Historia akcji' });
    // next to "Sterowanie" and "Legenda" (the Hud is built before this)
    (root.querySelector('.corner') ?? root).prepend(this.switchEl);   // its own row above the compass: the turn bar never covers it
    root.append(this.frameEl, this.label, this.pop);
    this.render();
  }

  render(): void {
    const on = this.ctl.on, av = this.ctl.available;
    this.box.checked = on;
    this.box.disabled = !av.enabled && !on;
    this.switchEl.title = on ? 'Tryb prod włączony: odznacz, żeby decyzje zostawały tylko w Code City' : av.tip;
    this.switchEl.classList.toggle('on', on);
    this.switchEl.classList.toggle('disabled', this.box.disabled);
    const f = frame(on);
    document.body.classList.toggle('prod-on', !!f.cls);
    this.frameEl.hidden = !on;
    this.label.hidden = !on;
    this.label.classList.toggle('busy', this.ctl.busy);
    if (!on && !this.pop.hidden) this.closeHistory();
    else if (!this.pop.hidden) this.renderHistory();
  }

  // -- "Historia akcji" ---------------------------------------------------------------------------------------------
  private toggleHistory(): void { if (this.pop.hidden) this.openHistory(); else this.closeHistory(); }
  private openHistory(): void {
    this.renderHistory();
    this.pop.hidden = false;
    this.untrack = trackPopover(this.pop, this.label, () => { this.untrack = null; this.pop.hidden = true; });
  }
  private closeHistory(): void { this.untrack?.(); this.untrack = null; this.pop.hidden = true; }

  private renderHistory(): void {
    const s = this.ctl.status;
    const list = s?.history ?? [];
    const when = (iso: string) => { const d = new Date(iso); return isNaN(d.getTime()) ? iso : d.toLocaleString('pl-PL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); };
    this.pop.replaceChildren(
      h('div', { class: 'pop-head' }, h('h3', null, 'Historia akcji'),
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Zamknij', title: 'Zamknij (Esc)', onclick: () => this.closeHistory() }, '×')),
      list.length ? h('ul', { class: 'prod-hist' }, ...list.slice(0, 10).map((a) => h('li', { class: a.ok ? 'ok' : 'fail' },
        h('span', { class: 'ph-when muted' }, when(a.at)), ' ',
        h('b', null, KIND_PL[a.kind] ?? a.kind), h('span', { class: 'muted' }, ` · ${a.target}${a.fridayStatus !== null ? ' · ' + a.fridayStatus : ''}`),
        h('div', { class: 'ph-sum' }, a.summary))))
        : h('p', { class: 'muted small' }, 'Jeszcze nic nie zostało wysłane do Friday.'),
      h('p', { class: 'muted small' }, `Do Friday idą: „Wyślij decyzje do Friday” i „Zatwierdź mapę kodu w Friday” w przeglądzie PR-a, odpowiedzi w kartach „Czeka na Ciebie” i „Zleć refaktor” (przyciski z czerwonym znacznikiem). ${cap(LOCAL_ONLY)}: reguły zależności, przenoszenie osiedli, oceny spaceru.`),
      h('div', { class: 'row-btns' },
        s?.guiUrl ? h('a', { class: 'btn small', href: s.guiUrl, target: '_blank', rel: 'noopener' }, 'Otwórz Friday') : null,
        h('button', { class: 'btn small', type: 'button', onclick: () => { this.closeHistory(); void this.ctl.toggle(false); } }, 'Wyłącz tryb prod')));
  }

  // -- dialogs ------------------------------------------------------------------------------------------------------
  /** A modal with a single result; Esc and the backdrop cancel. */
  private modal<T>(title: string, build: (done: (v: T) => void) => (Node | null)[], cancel: T): Promise<T> {
    document.querySelector('.modal-back.prod-modal')?.remove();
    return new Promise<T>((resolve) => {
      let unEsc = () => {};
      const done = (v: T) => { back.remove(); unEsc(); resolve(v); };
      const modal = h('div', { class: 'modal prod-dlg', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'prod-dlg-t' },
        h('div', { class: 'm-head' }, h('h2', { id: 'prod-dlg-t' }, title),
          h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Anuluj', title: 'Anuluj (Esc)', html: icon('close'), onclick: () => done(cancel) })),
        ...build(done));
      const back = h('div', { class: 'modal-back prod-modal', onclick: (e: Event) => { if (e.target === back) done(cancel); } }, modal);
      unEsc = escStack.push('prod-dialog', () => { if (!back.isConnected) return false; done(cancel); });
      document.body.append(back);
      (modal.querySelector('input, .prod-go') as HTMLElement | null)?.focus();
    });
  }

  /** The token of `[friday] prod_token_file`, typed once (kept in this browser's localStorage). */
  askToken(): Promise<string | null> {
    const err = this.tokenError;
    this.tokenError = null;
    return this.modal<string | null>('Włącz tryb prod', (done) => {
      const input = h('input', { class: 'prod-token', type: 'password', autocomplete: 'off', 'aria-label': 'Token trybu prod' }) as HTMLInputElement;
      const go = () => { if (input.value.trim()) done(input.value.trim()); };
      input.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Enter') go(); });
      return [
        h('p', null, 'Akcje oznaczone na czerwono wykona Friday: odpowiedzi na decyzje, poprawki agentów, zgłoszenia na GitHubie. Każdą potwierdzasz osobno.'),
        h('label', { class: 'rf-lbl' }, 'Token (zawartość pliku prod_token_file na serwerze Code City)', input),
        err ? h('p', { class: 'err' }, err) : null,
        h('p', { class: 'muted small' }, 'Token zostanie zapamiętany w tej przeglądarce. Zły token wyłącza tryb prod.'),
        h('div', { class: 'rf-foot' }, h('span', { class: 'spacer' }),
          h('button', { class: 'btn', type: 'button', onclick: () => done(null) }, 'Anuluj'),
          h('button', { class: 'btn primary prod-go', type: 'button', onclick: go }, 'Włącz')),
      ];
    }, null);
  }

  /** "Co zrobi Friday": every step with its consequence, cost and link; true only after "Wykonaj w Friday". */
  confirm(plan: ProdPlan): Promise<boolean> {
    return this.modal<boolean>(`${plan.title}: potwierdź akcję w Friday`, (done) => [
      h('p', { class: 'prod-warn' }, h('span', { class: 'ico-wrap', html: icon('alert') }),
        plan.steps.length === 1 ? 'Friday wykona tę akcję naprawdę:' : `Friday wykona naprawdę ${plan.steps.length} akcje, po kolei (pierwszy błąd zatrzymuje resztę):`),
      h('ol', { class: 'prod-steps' }, ...plan.steps.map((s) => h('li', null,
        h('b', null, s.title), h('p', null, s.effect),
        s.list?.length ? h('ol', { class: 'prod-list' }, ...s.list.map((x) => h('li', null, x))) : null, s.cost ? h('p', { class: 'muted small' }, s.cost) : null,
        s.link ? h('a', { class: 'small', href: s.link, target: '_blank', rel: 'noopener' }, 'Zobacz w Friday') : null))),
      h('div', { class: 'rf-foot' }, h('span', { class: 'spacer' }),
        h('button', { class: 'btn', type: 'button', onclick: () => done(false) }, 'Anuluj'),
        h('button', { class: 'btn primary prod-go', type: 'button', onclick: () => done(true) }, 'Wykonaj w Friday')),
    ], false);
  }
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
