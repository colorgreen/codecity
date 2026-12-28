// The "Zgłoś do Friday" window: the context as removable chips, a text field, the mic (Web Speech API, live interim
// text), "Przygotuj jako szkic", the exact request as a preview, and "Wyślij do Friday" (prod mode only; otherwise
// disabled with the reason). Esc closes it (the Escape stack); Ctrl+Enter sends.
import type { App } from '../app/app';
import type { AskController } from '../app/ask';
import { h, toast } from './dom';
import { icon } from './icons';
import { escStack } from '../logic/escape';
import { costText } from '../logic/prod';
import {
  ASK_TITLE, DRAFT_LABEL, DRAFT_TIP, MAX_TRANSCRIPT, askBody, askEffect, askState, joinSpeech, type AskChip, type AskSource,
} from '../logic/ask';
import { SpeechInput, speechCtor } from '../logic/speech';

export function openAskDialog(app: App, ctl: AskController, initial: AskChip[]): void {
  document.querySelector('.modal-back.ask-modal')?.remove();
  let chips = [...initial];
  let source: AskSource = 'text';
  let error: string | null = null;

  const text = h('textarea', { class: 'ask-text', rows: 5, maxlength: MAX_TRANSCRIPT, 'aria-label': 'Co Friday ma zrobić',
    placeholder: 'Co Friday ma zrobić? Np. „Ten plik jest w złym pakiecie, przenieś go do services.”' }) as HTMLTextAreaElement;
  const interim = h('p', { class: 'ask-interim', 'aria-live': 'polite' });
  const chipRow = h('div', { class: 'ask-chips', role: 'list', 'aria-label': 'Kontekst dołączony do zgłoszenia' });
  const draft = h('input', { type: 'checkbox', class: 'ask-draft-box' }) as HTMLInputElement;
  const draftLbl = h('label', { class: 'ask-draft', title: DRAFT_TIP }, draft, h('span', null, DRAFT_LABEL),
    h('span', { class: 'ask-info', 'aria-hidden': 'true' }, 'i'));
  const mic = h('button', { class: 'btn ask-mic', type: 'button', 'aria-pressed': 'false', title: 'Dyktuj po polsku (mikrofon przeglądarki)' });
  const count = h('span', { class: 'ask-count muted small' });
  const effect = h('p', { class: 'ask-effect small' });
  const why = h('p', { class: 'ask-why', role: 'status' });
  const err = h('p', { class: 'err ask-err', role: 'alert', hidden: true });
  const pre = h('pre', { class: 'ask-pre' });
  const preview = h('details', { class: 'ask-preview', open: !app.prod.on }, h('summary', null, 'Podgląd żądania do Friday'), pre);
  const go = h('button', { class: 'btn primary prod-act ask-go', type: 'button' }, 'Wyślij do Friday') as HTMLButtonElement;

  const speech = new SpeechInput(speechCtor(), {
    onFinal: (t) => { text.value = joinSpeech(text.value, t); source = 'speech'; render(); },
    onInterim: (t) => { interim.textContent = t; interim.hidden = !t; },
    onError: (m) => { error = m; render(); },
    onState: () => render(),
  });
  mic.hidden = !speech.supported;
  mic.addEventListener('click', () => { error = null; if (speech.listening) speech.stop(); else speech.start(); render(); });

  function render(): void {
    chipRow.replaceChildren(...(chips.length ? chips.map((c) => h('span', { class: 'chip ask-chip', role: 'listitem', title: c.text },
      h('span', null, c.label),
      h('button', { class: 'ask-chip-x', type: 'button', 'aria-label': `Usuń kontekst: ${c.label}`, title: 'Nie dołączaj',
        onclick: () => { chips = chips.filter((x) => x !== c); render(); } }, '×')))
      : [h('span', { class: 'muted small' }, 'Bez kontekstu z mapy.')]));
    mic.replaceChildren(h('span', { class: 'ico-wrap', html: icon('mic') }), speech.listening ? 'Zatrzymaj' : 'Dyktuj');
    mic.classList.toggle('rec', speech.listening);
    mic.setAttribute('aria-pressed', String(speech.listening));
    const body = askBody(app.prod.status?.app ?? null, chips, text.value, source, draft.checked);
    pre.textContent = `POST /api/dictations\n${JSON.stringify(body, null, 2)}`;
    count.textContent = `${body.transcript.length} / ${MAX_TRANSCRIPT}`;
    const cost = costText(app.prod.status?.costs, 'issuedraft', 'szkic zgłoszenia');
    effect.replaceChildren(askEffect(source, draft.checked), cost ? h('span', { class: 'muted' }, ' ' + cost) : '');
    const st = askState({ status: app.prod.status, projectAsk: ctl.projectAsk, prodOn: app.prod.on, text: text.value, chips, busy: ctl.busy });
    go.disabled = !st.canSend;
    go.title = st.reason ?? 'Wyślij do Friday (Ctrl+Enter)';
    why.replaceChildren(...(st.reason && st.reason !== 'Wysyłam…' ? [h('b', null, st.reason), st.detail ? h('span', { class: 'muted' }, ' ' + st.detail) : ''] : []));
    why.hidden = !st.reason;
    why.classList.toggle('off', !st.canSend && st.reason !== null && st.reason !== 'Wysyłam…');
    go.textContent = ctl.busy ? 'Wysyłam…' : 'Wyślij do Friday';
    err.hidden = !error;
    err.textContent = error ?? '';
  }

  let unEsc = () => {};
  const close = () => { speech.abort(); back.remove(); unEsc(); };
  const send = async () => {
    if (go.disabled) return;
    speech.stop();
    error = null;
    const body = askBody(null, chips, text.value, source, draft.checked);
    const p = ctl.send(chips, body.transcript, body.source, body.draft);
    render();
    try {
      const r = await p;
      close();
      const id = r.item.id !== null ? ` #${r.item.id}` : '';
      toast(`Friday analizuje zgłoszenie${id}. Issue na GitHubie założy runner.`, 'info',
        r.guiUrl ? { label: 'Otwórz w Friday', run: () => window.open(r.guiUrl!, '_blank', 'noopener') } : undefined);
    } catch (e) {
      error = (e as Error).message || 'Nie udało się wysłać zgłoszenia.';
      render();
    }
  };
  go.addEventListener('click', () => void send());
  text.addEventListener('input', () => render());
  text.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void send(); } });
  draft.addEventListener('change', () => render());

  const modal = h('div', { class: 'modal ask-dlg', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'ask-dlg-t' },
    h('div', { class: 'm-head' }, h('h2', { id: 'ask-dlg-t' }, ASK_TITLE),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Zamknij', title: 'Zamknij (Esc)', html: icon('close'), onclick: close })),
    chipRow, text, interim,
    h('div', { class: 'ask-row' }, mic, draftLbl, h('span', { class: 'spacer' }), count),
    effect, why, err, preview,
    h('div', { class: 'rf-foot' }, h('span', { class: 'spacer' }),
      h('button', { class: 'btn rf-close', type: 'button', onclick: close }, 'Anuluj'), go));
  // a click beside the window closes it only while nothing was written (no text lost by a stray tap)
  const back = h('div', { class: 'modal-back ask-modal', onclick: (e: Event) => { if (e.target === back && !text.value.trim()) close(); } }, modal);
  unEsc = escStack.push('ask', () => { if (!back.isConnected) return false; close(); });
  interim.hidden = true;
  render();
  document.body.append(back);
  text.focus();
}
