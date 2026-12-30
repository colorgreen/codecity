// DOM of the inside of a building. Right: the whole source of the file (line numbers, functions as anchors, the
// lines a PR changes marked). Left: what matters most and what you can do (role and state, the change of this PR,
// findings in this file, "Wróć do miasta", "Zmiana w PR", "Kopiuj ścieżkę", the functions), and folded under it the
// rest of the inside (props, exports, who uses it grouped by estate, what it uses, cargo). Middle: the model on a
// turntable, and under it a strip of metrics as small chips. Phones: the model and the metrics on top, the code in
// a bottom sheet whose header holds the left block, folded.
import type { App } from '../app/app';
import type { PrefabController } from '../app/prefab';
import type { BuildingDetail, Change, ChangeDetail } from '../types';
import { h, num, plural, toast } from './dom';
import { KIND_INFO } from '../logic/kinds';
import { KIND_COLORS, toCss } from '../logic/lens';
import { PrefabViewer } from '../scene/prefabViewer';
import { fieldTable, shapeChip } from './cards/common';
import { groupImporters, shareCount } from '../logic/shared';
import { LEVEL_NAME, areaLevel } from '../logic/areas';
import { buildingBrief, toneWord } from '../logic/brief';
import { statusWord } from '../logic/changes';
import { functionRange, markChanges, type LineMarks } from '../logic/sourceFile';
import { copyText } from '../logic/clipboard';
import { escapeHtml } from './bubbles';
import { icon } from './icons';
import { panelResizer } from './panel';
import { verdict, reasons } from './cards/brief';

const EXPORT: Record<string, string> = { component: 'komponent', function: 'funkcja', class: 'klasa', const: 'stała', type: 'typ' };

interface Finding { title: string; severity: string; line: number | null; open: () => void }

export class PrefabView {
  el: HTMLElement;
  private head: HTMLElement;
  private body: HTMLElement;
  private left: HTMLElement;
  private center: HTMLElement;
  private metrics: HTMLElement;
  private code: HTMLElement;
  private codeHead: HTMLElement;
  private codeNote: HTMLElement;
  private codeBox: HTMLElement;
  private info: HTMLDetailsElement;
  private banner: HTMLElement;
  private viewer: PrefabViewer;
  private shownId: string | null = null;
  /** what the code box shows now (rebuilt only when this changes) */
  private codeSig = '';
  private pendingScroll = false;
  visible = false;

  constructor(root: HTMLElement, private app: App, private ctl: PrefabController) {
    this.viewer = new PrefabViewer(() => app.reduced, () => app.input.invert);
    this.head = h('header', { class: 'pf-head' });
    this.left = h('aside', { class: 'pf-col pf-left', 'aria-label': 'Najważniejsze i akcje' });
    this.banner = h('div', { class: 'pf-banner' });
    this.metrics = h('ul', { class: 'pf-metrics', 'aria-label': 'Metryki pliku' });
    const model = h('div', { class: 'pf-model' }, this.viewer.canvas, h('p', { class: 'pf-hint muted small' }, 'Przeciągnij, żeby obrócić · kółko: przybliż'), this.banner);
    this.center = h('div', { class: 'pf-center' }, model, this.metrics);
    this.codeHead = h('div', { class: 'pf-code-title' });
    this.codeNote = h('p', { class: 'pf-code-note small muted' });
    // phones: the left block folds into the header of the code sheet
    this.info = h('details', { class: 'pf-info' }, h('summary', null, 'Najważniejsze i akcje')) as HTMLDetailsElement;
    this.codeBox = h('div', { class: 'pf-src', tabindex: '0', 'aria-label': 'Kod pliku' });
    this.codeBox.addEventListener('click', (e) => {
      const a = (e.target as Element).closest<HTMLElement>('.sl[data-fn]');
      if (a) this.ctl.focusLines(Number(a.dataset.n), Number(a.dataset.to));
    });
    this.code = h('section', { class: 'pf-code', 'aria-label': 'Cały kod pliku' },
      h('header', { class: 'pf-code-head' }, this.codeHead, this.info, this.codeNote), this.codeBox);
    this.code.append(panelResizer(this.code));
    this.body = h('div', { class: 'pf-body' }, this.left, this.center, this.code);
    this.el = h('section', { class: 'prefab', hidden: true, role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Wnętrze budynku' }, this.head, this.body);
    root.append(this.el);
  }

  show(id: string): void {
    const b = this.app.idx?.building(id);
    if (!b) return;
    this.visible = true;
    this.el.hidden = false;
    document.body.classList.add('in-prefab');
    if (this.shownId !== id) {
      this.shownId = id;
      this.codeSig = '';
      this.viewer.show(b.kind, b.shared, this.app.theme.name === 'night');
      this.left.scrollTop = 0;
      this.codeBox.scrollTop = 0;
    }
    this.render();
    (this.el.querySelector('.pf-back') as HTMLElement | null)?.focus({ preventScroll: true });
  }

  hide(): void {
    this.visible = false;
    this.shownId = null;
    this.codeSig = '';
    this.codeBox.replaceChildren();
    this.el.hidden = true;
    this.viewer.hide();
    document.body.classList.remove('in-prefab');
  }

  render(): void {
    if (!this.visible || !this.shownId) return;
    const app = this.app, idx = app.idx!, id = this.shownId, b = idx.building(id);
    if (!b) return;
    const det = app.details.get(id);
    const info = KIND_INFO[b.kind] ?? KIND_INFO.other;
    const back = () => this.ctl.exit();
    this.head.replaceChildren(
      h('div', { class: 'pf-titles' },
        h('div', { class: 'p-kicker' }, h('span', { class: 'sw', style: `background:${toCss(KIND_COLORS[b.kind] ?? KIND_COLORS.other)}` }), `Wnętrze · ${info.name} · ${info.role}`),
        h('h2', { class: 'pf-title' }, b.name), h('p', { class: 'mono muted pf-path' }, b.path)),
      h('button', { class: 'icon-btn pf-x', type: 'button', title: 'Wróć do miasta (Esc)', 'aria-label': 'Wróć do miasta', html: icon('close'), onclick: back }));
    const n = shareCount(b);
    this.banner.replaceChildren(...(b.shared ? [h('b', null, 'Budynek współdzielony'),
      h('span', null, ` · jedna definicja, używana w ${n} ${plural(n, 'osiedlu', 'osiedlach', 'osiedlach')}`)] : []));
    this.banner.hidden = !b.shared;
    this.banner.classList.toggle('shared', b.shared);
    this.renderMetrics(b);
    const change = this.changeOf(b.path);
    const keep = this.left.scrollTop;
    this.left.replaceChildren(...this.leftBlock(b, det, change).filter((x): x is Node => !!x));
    this.left.scrollTop = keep;
    // phones: the left block lives in the header of the code sheet
    if (app.compact) { if (this.left.parentElement !== this.info) this.info.append(this.left); }
    else if (this.left.parentElement !== this.body) this.body.prepend(this.left);
    this.renderCode(b.path, b.name, det, change);
  }

  /** The turn's change of this file and what the change card knows about it (loaded once per PR and path). */
  private changeOf(path: string): { status: Change['status']; additions: number; deletions: number; detail: ChangeDetail | null; loading: boolean } | null {
    const cc = this.app.changeCtl, c = this.app.turnCtl.turn && this.app.turnCtl.view !== 'po' ? cc.change(path) : null;
    if (!c) return null;
    const load = cc.load(path);
    return { status: c.status, additions: c.additions ?? 0, deletions: c.deletions ?? 0, detail: load.state === 'ok' ? load.detail : null, loading: load.state === 'loading' };
  }

  private renderMetrics(b: NonNullable<ReturnType<NonNullable<App['idx']>['building']>>): void {
    const chip = (label: string, value: string, cls = '', title = label) => h('li', { class: 'pf-m ' + cls, title }, h('span', { class: 'pf-m-l' }, label), h('b', null, value));
    this.metrics.replaceChildren(
      chip('linie kodu', num(b.nloc), b.nloc > 400 ? 'warn' : '', 'Linie kodu bez pustych i komentarzy (NLOC); limit 400'),
      chip('funkcje', num(b.functions)),
      chip('maks. złożoność', num(b.maxCc), b.maxCc > 10 ? 'warn' : '', 'Najwyższa złożoność cyklomatyczna funkcji; limit 10'),
      chip('commity 60 dni', num(b.churn), '', 'Commity, które zmieniły plik w 60 dniach przed skanem'),
      chip('testy', b.hasTests === true ? 'tak' : b.hasTests === false ? 'nie' : '?', b.hasTests === false ? 'warn' : b.hasTests ? 'ok' : ''),
      chip('używany w', `${b.usedBy.length} ${plural(b.usedBy.length, 'osiedlu', 'osiedlach', 'osiedlach')}`, b.shared ? 'shared' : '', 'Inne osiedla, których budynki go importują'));
  }

  private leftBlock(b: NonNullable<ReturnType<NonNullable<App['idx']>['building']>>, det: BuildingDetail | undefined,
    change: ReturnType<PrefabView['changeOf']>): (Node | null)[] {
    const app = this.app, idx = app.idx!, id = b.id;
    const info = KIND_INFO[b.kind] ?? KIND_INFO.other;
    const brief = buildingBrief(b, app.world!.buildings);
    const toMap = (sel: Parameters<PrefabController['exit']>[0]) => () => this.ctl.exit(sel);
    const sec = (title: string, ...c: (Node | string | null)[]) => h('section', { class: 'pf-sec' }, h('h3', null, title), ...c);
    const empty = (t: string) => h('p', { class: 'muted small' }, t);
    const openChange = () => { this.ctl.exit(); app.changeCtl.select(b.path, true); };
    // the change of this PR: its verdict when the change card knows it
    const changeLine = change ? h('p', { class: 'pf-change' },
      h('span', null, `W tym PR: ${statusWord(change.status)} · `), h('span', { class: 'add' }, '+' + change.additions), ' ', h('span', { class: 'del' }, '−' + change.deletions),
      change.detail ? h('span', { class: 'pf-change-v v-' + change.detail.verdict.tone }, ' · ' + change.detail.verdict.text) : null) : null;
    // findings in this file: the review's events of the turn (its smell events are the scan's smells below), then the smells of the scan
    const findings: Finding[] = [
      ...(app.turnCtl.turn?.events.filter((e) => (e.buildingId === id || e.file === b.path) && e.source !== 'smell') ?? []).map((e) => ({ title: e.title, severity: e.severity, line: e.line,
        open: () => (e.line ? this.ctl.focusLines(e.line) : this.ctl.exit({ t: 'ev', id: e.id })) })),
      ...app.world!.smells.filter((s) => s.buildingIds.includes(id)).map((s) => ({ title: s.title, severity: s.severity, line: s.file === b.path ? s.line : null,
        open: () => (s.file === b.path && s.line ? this.ctl.focusLines(s.line) : this.ctl.exit({ t: 'sm', id: s.id })) })),
    ];
    const fns = det ? [...det.functions].sort((a, z) => a.line - z.line) : [];
    const total = this.lineCount();
    const fnList = fns.length ? h('ol', { class: 'pf-fns' }, ...fns.map((f, i) => {
      const [from, to] = functionRange(fns, i, total || f.line + f.nloc);
      const on = this.ctl.focus?.from === from;
      return h('li', null, h('button', { class: 'pf-fn' + (on ? ' on' : '') + (f.cc > 10 ? ' hot' : ''), type: 'button', title: `Pokaż w kodzie: linia ${f.line}`,
        onclick: () => this.ctl.focusLines(from, to) },
      h('span', { class: 'mono pf-fn-n' }, f.name), h('span', { class: 'pf-fn-cc', title: 'złożoność cyklomatyczna' }, 'CC ' + f.cc), h('span', { class: 'muted small' }, ':' + f.line)));
    })) : empty(det ? 'brak funkcji' : 'Wczytuję funkcje…');
    const copy = async () => {
      const r = await copyText(b.path);
      toast(r === 'failed' ? 'Nie udało się skopiować ścieżki.' : 'Skopiowano ścieżkę: ' + b.path, r === 'failed' ? 'error' : 'info');
    };
    const btn = (label: string, f: () => void, cls = '', title = label) => h('button', { class: 'btn ' + cls, type: 'button', title, onclick: f }, label);
    const groups = det ? [...groupImporters(det.importsIn, idx.areaOf)] : [];
    const crumb = (aid: string) => idx.tree.label(aid) || 'poza osiedlem';
    return [
      verdict(`${info.name} · ${toneWord(brief.tone)}`, brief.tone),
      reasons(brief.reasons),
      changeLine,
      h('div', { class: 'pf-actions' },
        btn('Wróć do miasta', () => this.ctl.exit(), 'primary pf-back', 'Wyjdź do miejsca, z którego wszedłeś (Esc)'),
        change ? btn('Zmiana w PR', openChange, '', 'Karta zmiany tego pliku: co robi zmiana, diff i powody') : null,
        btn('Pokaż na mapie', toMap({ t: 'b', id }), '', 'Wyjdź i pokaż budynek na mapie'),
        btn('Kopiuj ścieżkę', () => void copy(), '', b.path),
        btn('Zgłoś do Friday', () => this.app.ask.open(), 'prod-act', 'Napisz albo podyktuj, co Friday ma zrobić z tym plikiem; zaznaczone linie idą jako kontekst (Z)')),
      findings.length ? sec(`Zgłoszenia w tym pliku (${findings.length})`, h('ul', { class: 'pf-finds' }, ...findings.slice(0, 12).map((f) => h('li', null,
        h('button', { class: 'link sev-' + f.severity, type: 'button', title: f.line ? `Pokaż w kodzie: linia ${f.line}` : 'Pokaż na mapie', onclick: f.open },
          f.title), f.line ? h('span', { class: 'muted small' }, ' :' + f.line) : null)))) : null,
      sec(`Funkcje (${fns.length})`, fnList),
      det ? h('details', { class: 'pf-more' }, h('summary', null, 'Więcej o pliku'),
        sec(`Właściwości (${det.props.length})`, det.props.length ? h('table', { class: 'fields props' }, h('tbody', null, ...det.props.map((p) => h('tr', null,
          h('td', { class: 'mono' }, p.name, p.optional ? h('span', { class: 'opt', title: 'opcjonalna' }, '?') : null),
          h('td', { class: 'mono muted' }, p.type))))) : empty('brak właściwości lub parametrów')),
        sec(`Eksporty (${det.exports.length})`, det.exports.length ? h('ul', { class: 'links' }, ...det.exports.map((e) =>
          h('li', null, h('button', { class: 'link', type: 'button', title: `Pokaż w kodzie: linia ${e.line}`, onclick: () => this.ctl.focusLines(e.line) },
            h('span', { class: 'chip' }, EXPORT[e.kind] ?? e.kind), ' ', h('span', { class: 'mono' }, e.name)), h('span', { class: 'muted' }, ' :' + e.line)))) : empty('nic nie eksportuje')),
        sec(`Używany przez (${det.importsIn.length})`, groups.length ? h('ul', { class: 'pf-groups' }, ...groups.map(([aid, list]) => h('li', null,
          h('button', { class: 'link area-link', type: 'button', title: 'Wyjdź i leć do osiedla', onclick: toMap({ t: 'a', id: aid }) },
            crumb(aid), aid === b.areaId ? ' (to samo osiedle)' : ''),
          h('span', { class: 'muted small' }, ` · ${LEVEL_NAME[areaLevel(idx.area(aid)?.depth ?? 0)]}`),
          h('ul', { class: 'links' }, ...list.map((u) => h('li', null, h('button', { class: 'link path', type: 'button', title: 'Wejdź do tego budynku', onclick: () => void this.ctl.enter(u) },
            idx.building(u)?.name ?? u))))))) : empty('nikt go nie importuje')),
        sec(`Używa (${det.importsOut.length})`, det.importsOut.length ? h('ul', { class: 'links' }, ...det.importsOut.map((u) => h('li', null,
          h('button', { class: 'link path', type: 'button', title: 'Wejdź do tego budynku', onclick: () => void this.ctl.enter(u) }, idx.building(u)?.path ?? u)))) : empty('niczego nie importuje')),
        sec(`Ładunki (${det.shapes.length})`, det.shapes.length ? h('div', { class: 'cargo-list' }, ...det.shapes.map((sid) => {
          const s = idx.shapes.get(sid);
          if (!s) return h('p', { class: 'muted' }, sid);
          return h('div', { class: 'cargo shape-' + s.kind }, h('h4', null,
            h('button', { class: 'link', type: 'button', title: 'Wyjdź i pokaż ładunek na mapie', onclick: toMap({ t: 'sh', id: sid }) }, s.name), ' ', shapeChip(s.kind)), fieldTable(s));
        })) : empty('nie używa kształtów danych'))) : null,
    ];
  }

  private lineCount(): number {
    const p = this.ctl.path;
    if (!p) return 0;
    const s = this.ctl.source(p);
    return s.state === 'ok' ? s.text.lines.length : 0;
  }

  /** The whole file, line by line; rebuilt only when the file, its text or the marks change. */
  private renderCode(path: string, name: string, det: BuildingDetail | undefined, change: ReturnType<PrefabView['changeOf']>): void {
    const src = this.ctl.source(path);
    this.codeHead.replaceChildren(h('h3', null, 'Kod · ', h('span', { class: 'mono' }, name)));
    if (src.state !== 'ok') {
      const sig = path + '|' + src.state;
      this.codeNote.replaceChildren();
      if (sig === this.codeSig) return;
      this.codeSig = sig;
      this.codeBox.replaceChildren(src.state === 'loading' ? h('p', { class: 'muted pf-src-msg' }, 'Wczytuję kod pliku…')
        : h('div', { class: 'pf-src-msg' }, h('p', { class: 'err' }, src.message), h('button', { class: 'btn', type: 'button', onclick: () => this.ctl.retrySource(path) }, 'Spróbuj ponownie')));
      return;
    }
    const lines = src.text.lines;
    let marks: LineMarks | null = null;
    let note = '';
    if (change) {
      if (change.loading) note = 'Wczytuję zmiany PR…';
      else if (!change.detail?.diff) note = 'Diff tego PR-a jest niedostępny: zmienionych linii nie da się wskazać.';
      else {
        marks = markChanges(lines, change.detail.diff.hunks);
        note = marks.side === 'head' ? `Zielone linie: dodane lub zmienione w tym PR (${marks.added.size}).`
          : marks.side === 'base' ? `Ta wersja jest sprzed PR-a: czerwone linie PR usuwa lub zmienia (${marks.removed.size}).`
            : 'Zmienionych linii PR-a nie widać w tej wersji pliku.';
        if (change.detail.diff.truncated) note += ' Diff jest przycięty.';
      }
    }
    const count = src.text.complete ? `${num(lines.length)} ${plural(lines.length, 'linia', 'linie', 'linii')}` : `pokazano pierwsze ${num(lines.length)} linii, plik jest dłuższy`;
    this.codeNote.replaceChildren(h('span', null, count), ...(note ? [h('span', null, ' · ' + note)] : []));
    const fns = det ? [...det.functions].sort((a, z) => a.line - z.line) : [];
    const sig = `${path}|${lines.length}|${src.text.complete}|${fns.length}|${marks ? marks.side + marks.added.size + ':' + marks.removed.size : '-'}`;
    if (sig !== this.codeSig) {
      this.codeSig = sig;
      const fnAt = new Map<number, { name: string; to: number }>();
      fns.forEach((f, i) => { if (!fnAt.has(f.line)) fnAt.set(f.line, { name: f.name, to: functionRange(fns, i, lines.length)[1] }); });
      const html: string[] = [];
      for (let i = 0; i < lines.length; i++) {
        const n = i + 1, fn = fnAt.get(n);
        const cls = 'sl' + (marks?.added.has(n) ? ' add' : '') + (marks?.removed.has(n) ? ' del' : '') + (fn ? ' fn' : '');
        html.push(`<div class="${cls}" data-n="${n}"${fn ? ` data-fn="${escapeHtml(fn.name)}" data-to="${fn.to}" title="${escapeHtml(fn.name)}: pokaż funkcję"` : ''}><span class="ln">${n}</span><span class="tx">${escapeHtml(lines[i]) || ' '}</span></div>`);
      }
      this.codeBox.innerHTML = html.join('');
      // a function picked while the code was still loading is scrolled to now
      this.focusCode(this.pendingScroll);
      this.pendingScroll = false;
    }
  }

  /** Light the focused range; with `scroll` bring its first line into view. */
  focusCode(scroll: boolean): void {
    for (const el of this.codeBox.querySelectorAll('.sl.on')) el.classList.remove('on');
    const f = this.ctl.focus;
    if (!f) return;
    const rows = this.codeBox.children;
    for (let n = f.from; n <= f.to && n <= rows.length; n++) rows[n - 1]?.classList.add('on');
    const first = rows[f.from - 1] as HTMLElement | undefined;
    if (scroll && !first) this.pendingScroll = true;
    if (scroll && first) {
      // on phones the sheet scrolls with the code box
      this.codeBox.scrollTo({ top: Math.max(0, first.offsetTop - this.codeBox.clientHeight * 0.2), behavior: this.app.reduced ? 'auto' : 'smooth' });
      if (this.app.compact) this.code.scrollIntoView({ block: 'nearest' });
    }
  }
}
