// The window of "Zapytaj o ten element": the conversation with Friday about one place, beside the map (a sheet on phones).
// Files the answer names are links that open the building at that line.
import type { App } from '../app/app';
import type { QuestionController } from '../app/questions';
import { h } from './dom';
import { icon } from './icons';
import { codeRows } from './codePane';
import { escStack } from '../logic/escape';
import { blocks, codeRef, QUESTION_MAX, type Inline, type QuestionMessage } from '../logic/questions';

/** Languages of fenced code whose file ending is not their name. */
const EXT: Record<string, string> = { python: 'py', typescript: 'ts', javascript: 'js', bash: 'sh' };

export class QuestionPanel {
  el: HTMLElement;
  private title = h('h2', { class: 'qa-t' });
  private sub = h('p', { class: 'qa-sub muted small' });
  private list = h('div', { class: 'qa-list', role: 'log', 'aria-live': 'polite' });
  private note = h('p', { class: 'qa-note small', role: 'status' });
  private text = h('textarea', { class: 'ask-text qa-text', rows: 2, maxlength: QUESTION_MAX, 'aria-label': 'Pytanie', placeholder: 'Np. „Dlaczego ta klasa jest w tym miejscu?”' }) as HTMLTextAreaElement;
  private go = h('button', { class: 'btn primary', type: 'button', title: 'Wyślij (Enter)', onclick: () => void this.send() }, 'Zapytaj') as HTMLButtonElement;
  private unEsc = () => {};
  private sig = '';

  constructor(root: HTMLElement, private app: App, private ctl: QuestionController) {
    this.el = h('section', { class: 'qa', hidden: true, role: 'dialog', 'aria-label': 'Zapytaj o ten element' },
      h('div', { class: 'qa-head' }, h('div', { class: 'qa-heads' }, this.title, this.sub),
        h('button', { class: 'icon-btn', type: 'button', title: 'Zamknij (Esc)', 'aria-label': 'Zamknij', html: icon('close'), onclick: () => this.close() })),
      this.list, this.note, h('div', { class: 'qa-in' }, this.text, this.go));
    this.text.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); void this.send(); } });
    this.text.addEventListener('input', () => this.controls());
    root.append(this.el);
  }

  get isOpen(): boolean { return !this.el.hidden; }

  open(): void {
    if (!this.isOpen) { this.unEsc = escStack.push('question', () => { if (!this.isOpen) return false; this.close(); }); this.el.hidden = false; }
    this.sig = '';
    this.render();
    this.text.focus();
  }
  close(): void { this.unEsc(); this.unEsc = () => {}; this.el.hidden = true; }

  private async send(): Promise<void> {
    const v = this.text.value;
    if (this.go.disabled) return;
    if (await this.ctl.send(v) && this.text.value === v) { this.text.value = ''; this.controls(); }
  }

  private controls(): void { const d = this.ctl.data; this.go.disabled = !d?.enabled || this.ctl.sending || !this.text.value.trim(); }

  render(): void {
    const { target: t, data: d, error, sending } = this.ctl;
    if (!this.isOpen || !t) return;
    this.title.textContent = t.title;
    this.sub.textContent = [t.path ? t.path + (t.line ? `:${t.line}` : '') : null, t.prId ? `rozmowa o PR #${t.prId}` : null].filter(Boolean).join(' · ');
    this.controls();
    const wait = sending ? 'Wysyłam…' : d?.pending ? 'Friday czyta kod i odpowiada…' : !d && !error ? 'Wczytuję…' : '';
    this.note.textContent = error ?? (d && !d.enabled ? d.reason ?? '' : wait);
    this.note.classList.toggle('err', !!error);
    this.note.classList.toggle('wait', !error && !!wait);
    const sig = JSON.stringify([t, d?.messages.map((m) => m.id)]);
    if (sig === this.sig) return;
    this.sig = sig;
    this.list.replaceChildren(...(d?.messages.length ? d.messages.map((m) => this.message(m))
      : d ? [h('p', { class: 'muted small' }, 'Napisz pytanie. Friday sprawdzi je w plikach projektu i tu odpowie.')] : []));
    this.list.scrollTop = this.list.scrollHeight;
  }

  private message(m: QuestionMessage): HTMLElement {
    if (m.role === 'user') return h('div', { class: 'qa-m me' }, m.about && m.about !== this.ctl.target?.path ? h('span', { class: 'qa-about' }, m.about) : null, m.text);
    const out: HTMLElement[] = [];
    let ul: HTMLElement | null = null;
    for (const b of blocks(m.text)) {
      if (b.t !== 'li') ul = null;
      if (b.t === 'li') { if (!ul) out.push(ul = h('ul')); ul.append(h('li', null, ...this.inline(b.parts))); }
      else if (b.t === 'code') out.push(h('div', { class: 'qa-code src', html: codeRows('x.' + (EXT[b.lang] ?? b.lang), b.lines) }));
      else out.push(h(b.t === 'h' ? 'h3' : 'p', null, ...this.inline(b.parts)));
    }
    return h('div', { class: 'qa-m friday' }, ...out);
  }

  private inline(parts: Inline[]): (Node | string)[] {
    return parts.map((p) => {
      if (p.t === 'text') return p.v;
      if (p.t === 'bold') return h('b', null, p.v);
      const ref = codeRef(p.v), b = ref && this.find(ref.path);
      if (!ref || !b) return h('code', null, p.v);
      return h('button', { class: 'link mono', type: 'button', title: ref.line ? `Otwórz ${b.path} w linii ${ref.line}` : `Zaznacz ${b.path} na mapie`,
        onclick: () => { if (ref.line) void this.app.prefab.openAt(b.id, ref.line); else this.app.select({ t: 'b', id: b.id }); } }, p.v);
    });
  }

  /** The building of a path the answer names; a bare file name only when one building has it. */
  private find(path: string) {
    const all = this.app.world?.buildings ?? [], hit = all.find((b) => b.path === path);
    if (hit) return hit;
    const tail = all.filter((b) => b.path.endsWith('/' + path));
    return tail.length === 1 ? tail[0] : null;
  }
}
