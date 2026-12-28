// "Zleć refaktor": one order for a whole ranked estate, loaded from the server's template. The owner copies the title
// and the body into a new issue himself: nothing is sent anywhere.
import type { App } from '../app/app';
import type { IssueDraft } from '../types';
import { h } from './dom';
import { icon } from './icons';
import { copyText } from '../logic/clipboard';
import { escapeHtml } from './bubbles';
import { escStack } from '../logic/escape';

/** Small, safe markdown preview: headings, bullet lists, paragraphs, `code` and **bold** (text is escaped first). */
export function mdToHtml(md: string): string {
  const inline = (s: string) => escapeHtml(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
  const out: string[] = [];
  let list = false;
  for (const line of md.split('\n')) {
    const m = /^(#{1,4})\s+(.*)$/.exec(line), li = /^\s*[-*]\s+(.*)$/.exec(line);
    if (!li && list) { out.push('</ul>'); list = false; }
    if (m) out.push(`<h${Math.min(6, m[1].length + 2)}>${inline(m[2])}</h${Math.min(6, m[1].length + 2)}>`);
    else if (li) { if (!list) { out.push('<ul>'); list = true; } out.push(`<li>${inline(li[1])}</li>`); }
    else if (line.trim()) out.push(`<p>${inline(line)}</p>`);
  }
  if (list) out.push('</ul>');
  return out.join('');
}

/** `onCopied` runs when the title or the body was copied (the walk counts the order as given). */
export async function openRefactorDialog(app: App, areaId: string, onCopied?: () => void): Promise<void> {
  document.querySelector('.modal-back')?.remove();
  const area = app.idx?.area(areaId);
  const status = h('p', { class: 'rf-status', role: 'status', 'aria-live': 'polite' });
  const body = h('div', { class: 'rf-body' }, h('p', { class: 'muted' }, 'Przygotowuję szkic…'));
  const foot = h('div', { class: 'rf-foot' });
  const closeBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Zamknij', title: 'Zamknij (Esc)', html: icon('close'), onclick: () => close() });
  const modal = h('div', { class: 'modal rf', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'rf-title' },
    h('div', { class: 'm-head' }, h('h2', { id: 'rf-title' }, 'Zleć refaktor', area ? h('span', { class: 'muted rf-where' }, ' · ' + area.name) : null), closeBtn),
    h('p', { class: 'rf-note' }, h('span', { class: 'ico-wrap', html: icon('accept') }), app.prod.on
      ? 'Nic nie zostało wysłane. Wklej to jako nowe zgłoszenie albo wyślij do Friday (tryb prod).' : 'Nic nie zostało wysłane. Wklej to jako nowe zgłoszenie.'),
    body, foot, status);
  const back = h('div', { class: 'modal-back', onclick: (e: Event) => { if (e.target === back) close(); } }, modal);
  // a layer of the Escape stack while open (logic/escape.ts)
  const unEsc = escStack.push('refactor-dialog', () => { if (!back.isConnected) return false; back.remove(); });
  function close() { back.remove(); unEsc(); }
  document.body.append(back);
  closeBtn.focus();
  if (!app.source.refactorDraft) { body.replaceChildren(h('p', { class: 'err' }, 'Ten serwer nie przygotowuje szkiców refaktoru.')); return; }
  let d: IssueDraft;
  try {
    d = await app.source.refactorDraft(app.key, areaId);
  } catch (e) {
    body.replaceChildren(h('p', { class: 'err' }, 'Nie udało się przygotować szkicu: ' + ((e as Error).message ?? e)));
    return;
  }
  const raw = h('textarea', { class: 'rf-raw mono', readonly: true, rows: '14', 'aria-label': 'Treść zgłoszenia (markdown)' }) as HTMLTextAreaElement;
  raw.value = d.body;
  const preview = h('div', { class: 'rf-md', html: mdToHtml(d.body) });
  const tabs = h('div', { class: 'rf-tabs', role: 'tablist' });
  const show = (which: 'md' | 'raw') => {
    preview.hidden = which !== 'md'; raw.hidden = which !== 'raw';
    for (const b of tabs.children) b.setAttribute('aria-selected', String((b as HTMLElement).dataset.tab === which));
  };
  tabs.append(
    h('button', { class: 'rf-tab', type: 'button', role: 'tab', 'data-tab': 'md', onclick: () => show('md') }, 'Podgląd'),
    h('button', { class: 'rf-tab', type: 'button', role: 'tab', 'data-tab': 'raw', onclick: () => show('raw') }, 'Tekst (markdown)'));
  const titleIn = h('input', { class: 'rf-title-in', type: 'text', readonly: true, value: d.title, 'aria-label': 'Tytuł zgłoszenia' }) as HTMLInputElement;
  body.replaceChildren(
    h('label', { class: 'rf-lbl' }, 'Tytuł', titleIn),
    h('div', { class: 'chips' }, h('span', { class: 'chip' }, 'typ: ' + d.type), ...d.components.map((c) => h('span', { class: 'chip' }, 'komponent: ' + c)),
      d.files.length ? h('span', { class: 'chip' }, `${d.files.length} plików`) : null),
    h('div', { class: 'rf-lbl' }, 'Treść', tabs), preview, raw);
  show('md');
  const copy = async (text: string, what: string, el: HTMLInputElement | HTMLTextAreaElement) => {
    const r = await copyText(text);
    if (r === 'failed') {
      // last resort: the text is selected for a manual Ctrl+C
      if (el === raw) show('raw');
      el.focus(); el.select();
      status.textContent = app.compact ? 'Przeglądarka nie pozwoliła skopiować. Tekst jest zaznaczony: przytrzymaj go i wybierz „Kopiuj”.'
        : 'Przeglądarka nie pozwoliła skopiować. Tekst jest zaznaczony: naciśnij Ctrl+C.';
      status.className = 'rf-status err';
    } else {
      status.textContent = `Skopiowano ${what}. Nic nie zostało wysłane.`;
      onCopied?.();
      status.className = 'rf-status ok';
    }
  };
  foot.replaceChildren(
    h('button', { class: 'btn rf-copy-title', type: 'button', onclick: () => void copy(d.title, 'tytuł', titleIn) }, h('span', { class: 'ico-wrap', html: icon('copy') }), 'Kopiuj tytuł'),
    h('button', { class: 'btn primary rf-copy', type: 'button', onclick: () => void copy(d.body, 'treść', raw) }, h('span', { class: 'ico-wrap', html: icon('copy') }), 'Kopiuj treść'),
    // prod mode: the same order sent to Friday's queue (an issue on GitHub), after a confirmation (app/prod.ts)
    app.prod.on ? h('button', { class: 'btn prod-act rf-send', type: 'button', title: 'Friday doda to zgłoszenie do kolejki i założy issue na GitHubie',
      onclick: async () => {
        if (!(await app.prod.orderRefactor(areaId, area?.name ?? areaId, d))) return;
        status.textContent = 'Wysłane do Friday: zgłoszenie czeka w kolejce, issue założy runner.';
        status.className = 'rf-status ok';
        onCopied?.();
      } }, h('span', { class: 'ico-wrap', html: icon('alert') }), 'Wyślij do Friday') : '',
    h('span', { class: 'spacer' }),
    h('button', { class: 'btn rf-close', type: 'button', onclick: () => close() }, 'Zamknij'));
}
