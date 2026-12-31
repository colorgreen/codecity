// Source code as rows with syntax colours: the rows of the inside of a building, and a panel with one file at a line,
// opened next to a view that names lines ("linia 2230").
import { h, num, plural } from './dom';
import { icon } from './icons';
import { escStack } from '../logic/escape';
import { highlight, langOf } from '../logic/highlight';
import { loadWhole, type SourceText } from '../logic/sourceFile';
import type { SourceExcerpt } from '../types';

/** The rows of a file as HTML; `row` gives the extra class and attributes (already escaped) of a line. */
export function codeRows(path: string, lines: string[], row: (n: number) => { cls: string; attrs: string } = () => ({ cls: '', attrs: '' })): string {
  return highlight(lines, langOf(path)).map((html, i) => {
    const r = row(i + 1);
    return `<div class="sl${r.cls}" data-n="${i + 1}"${r.attrs}><span class="ln">${i + 1}</span><span class="tx">${html || ' '}</span></div>`;
  }).join('');
}

export interface CodePaneOptions {
  path: string;
  read: (line: number | null, context: number) => Promise<SourceExcerpt>;
  /** "Wejdź do środka": the inside of the building at the line shown; null when the map has no such building */
  enter: ((line: number) => void) | null;
  onClose: () => void;
}

export class CodePane {
  el: HTMLElement;
  private box = h('div', { class: 'pf-src', tabindex: '0', 'aria-label': 'Kod pliku' });
  private where = h('b', null);
  private note = h('div', { class: 'small muted' });
  private line = 1;
  private text: SourceText | null = null;
  private loading = false;
  private token = 0;
  private unEsc: () => void = () => {};

  constructor(private o: CodePaneOptions) {
    this.el = h('section', { class: 'code-pane', 'aria-label': 'Kod', hidden: true },
      h('header', null, h('div', { class: 'cp-t' }, h('span', { class: 'mono' }, o.path.split('/').pop()!), ' ', this.where, this.note),
        o.enter ? h('button', { class: 'btn small', type: 'button', title: 'Wejdź do budynku tego pliku, w to samo miejsce kodu', onclick: () => o.enter!(this.line) }, 'Wejdź do środka') : null,
        h('button', { class: 'icon-btn', type: 'button', title: 'Zamknij kod', 'aria-label': 'Zamknij kod', html: icon('close'), onclick: () => this.close() })),
      this.box);
  }

  /** Another version of the file: forget the text; `note` says which version it is. */
  reset(note: string): void { this.text = null; this.token++; this.loading = false; this.note.textContent = note; if (this.open) void this.show(this.line); }
  get open(): boolean { return !this.el.hidden; }
  close(): void { this.unEsc(); this.unEsc = () => {}; this.el.hidden = true; this.o.onClose(); }

  async show(line: number): Promise<void> {
    this.line = line;
    if (!this.open) this.unEsc = escStack.push('code', () => { if (!this.el.isConnected) return false; this.close(); });
    this.el.hidden = false;
    this.where.textContent = `linia ${num(line)}`;
    if (this.text) { this.focus(); return; }
    if (this.loading) return;
    this.loading = true;
    const mine = ++this.token;
    this.box.replaceChildren(h('p', { class: 'muted pf-src-msg' }, 'Wczytuję kod…'));
    try {
      const text = await loadWhole(this.o.read);
      if (mine !== this.token) return;
      this.text = text;
      this.box.innerHTML = codeRows(this.o.path, this.text.lines);
      this.focus();
    } catch (e) {
      if (mine !== this.token) return;
      this.box.replaceChildren(h('p', { class: 'err pf-src-msg' }, (e as Error).message));
    } finally { if (mine === this.token) this.loading = false; }
  }

  private focus(): void {
    this.box.querySelector('.sl.on')?.classList.remove('on');
    const row = this.box.children[this.line - 1] as HTMLElement | undefined;
    if (!row) {
      const n = this.text!.lines.length;
      this.where.textContent = `linii ${num(this.line)} tu nie ma (${num(n)} ${plural(n, 'linia', 'linie', 'linii')})`;
      return;
    }
    row.classList.add('on');
    this.box.scrollTop = Math.max(0, row.offsetTop - this.box.clientHeight * 0.3);
  }
}
