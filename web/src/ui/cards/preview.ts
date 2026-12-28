// "Podgląd" of a building card (docs/contract.md, "Previews"): the component's stories rendered by the project's
// Storybook build in a sandboxed iframe, right under the verdict, open by default. The iframe exists only while the
// card is on screen with the section open; the section is one element kept across re-renders of the same card (the
// panel keeps it in place), so a sync does not reload the story.
import type { App } from '../../app/app';
import type { Building, StoryRef } from '../../types';
import { h } from '../dom';
import { previewSrc, type PreviewFrame } from '../../data/source';

/** Story chips shown before "więcej (N)". */
export const STORY_CHIPS = 6;
/** No word from Storybook this long after the page loaded: the story is taken as shown. */
const QUIET_MS = 1500;
/** No load at all this long: the preview failed. */
const TIMEOUT_MS = 15000;

/**
 * The sandbox of the iframe. Storybook 10's preview renders with scripts alone (an opaque origin: it cannot read the
 * app's storage or cookies, nor reach its DOM); it talks to the card only by postMessage.
 */
export const PREVIEW_SANDBOX = 'allow-scripts';

/** What a message of the Storybook channel says about the story: rendered, failed, or nothing we care about. */
export function storyEvent(data: unknown): 'rendered' | 'error' | null {
  let d = data;
  if (typeof d === 'string') { try { d = JSON.parse(d); } catch { return null; } }
  const m = d as { key?: string; event?: { type?: string } } | null;
  if (!m || m.key !== 'storybook-channel' || !m.event?.type) return null;
  const t = m.event.type;
  if (t === 'storyRendered' || t === 'docsRendered') return 'rendered';
  if (t === 'storyErrored' || t === 'storyThrewException' || t === 'storyMissing' || t === 'storyIndexInvalidated') return 'error';
  return null;
}

/** The chips to show: the first `max` stories and how many wait behind "więcej (N)" (the selected one always shows). */
export function storyChips(stories: readonly StoryRef[], selected: string | null, all: boolean, max = STORY_CHIPS): { shown: StoryRef[]; rest: number } {
  if (all || stories.length <= max) return { shown: [...stories], rest: 0 };
  const shown = stories.slice(0, max);
  const sel = stories.find((s) => s.id === selected);
  if (sel && !shown.includes(sel)) shown[max - 1] = sel;
  return { shown, rest: stories.length - max };
}

interface Cached { key: string; el: HTMLElement }
let cached: Cached | null = null;

/** The "Podgląd" section of a building with stories (null without them). */
export function previewSection(app: App, b: Building): HTMLElement | null {
  const stories = b.preview?.stories ?? [];
  if (!stories.length || !app.source.preview) return null;
  const key = `${app.key}|${b.id}|${stories.map((s) => s.id).join(',')}`;
  if (cached?.key === key && cached.el.isConnected) return cached.el;
  const el = build(app, b, stories);
  cached = { key, el };
  return el;
}

/** The card closed: no iframe stays behind. */
export function dropPreviews(root: Element): void {
  const secs = [...root.querySelectorAll('details.pv')];
  if (root instanceof Element && root.matches('details.pv')) secs.push(root);
  for (const s of secs) s.dispatchEvent(new Event('pv-gone'));
  for (const f of root.querySelectorAll('iframe.pv-frame')) f.remove();
  if (cached && (root === cached.el || root.contains(cached.el))) cached = null;
}

function build(app: App, b: Building, stories: readonly StoryRef[]): HTMLElement {
  let selected = stories[0].id, all = false;
  const stale = !!app.world?.project.preview?.stale;
  const chips = h('div', { class: 'pv-chips', role: 'tablist', 'aria-label': 'Historyjki' });
  const status = h('div', { class: 'pv-status', role: 'status' });
  const stage = h('div', { class: 'pv-stage' }, status);
  const open = h('a', { class: 'pv-open', target: '_blank', rel: 'noopener' }, 'Otwórz osobno');
  const sec = h('details', { class: 'pv', open: true },
    h('summary', null, 'Podgląd'),
    stale ? h('p', { class: 'pv-stale small muted' }, 'Podgląd z wcześniejszej wersji kodu') : null,
    chips, stage, h('div', { class: 'pv-foot' }, open));
  let frame: HTMLIFrameElement | null = null;
  let timer = 0;
  const setState = (s: 'loading' | 'ready' | 'error') => {
    stage.dataset.state = s;
    status.textContent = s === 'loading' ? 'Wczytuję podgląd…' : s === 'error' ? 'Nie udało się pokazać podglądu' : '';
  };
  const onMessage = (e: MessageEvent) => {
    if (!sec.isConnected) { drop(); return; }
    if (!frame || e.source !== frame.contentWindow) return;
    const ev = storyEvent(e.data);
    if (!ev) return;
    clearTimeout(timer);
    setState(ev === 'rendered' ? 'ready' : 'error');
  };
  const drop = () => {
    clearTimeout(timer);
    window.removeEventListener('message', onMessage);
    frame?.remove();
    frame = null;
  };
  const target = (): PreviewFrame => app.source.preview!(app.key, selected);
  const mount = () => {
    if (frame || !sec.open || !sec.isConnected) return;
    const t = target();
    frame = h('iframe', { class: 'pv-frame', title: `Podgląd: ${b.name}`, sandbox: PREVIEW_SANDBOX, loading: 'eager', referrerpolicy: 'no-referrer' });
    window.addEventListener('message', onMessage);
    setState('loading');
    const f = frame;
    f.addEventListener('load', () => {
      // a page without the Storybook channel (or an older build): shown once it loaded and kept quiet a moment
      clearTimeout(timer);
      timer = window.setTimeout(() => { if (frame === f && stage.dataset.state === 'loading') setState('ready'); }, QUIET_MS);
    });
    timer = window.setTimeout(() => { if (frame === f && stage.dataset.state === 'loading') setState('error'); }, TIMEOUT_MS);
    if (t.srcdoc !== undefined) f.srcdoc = t.srcdoc; else f.src = t.src;
    stage.append(f);
  };
  const renderChips = () => {
    const { shown, rest } = storyChips(stories, selected, all);
    chips.replaceChildren(...shown.map((s) => h('button', { class: 'chip pv-chip' + (s.id === selected ? ' on' : ''), type: 'button', role: 'tab',
      'aria-selected': s.id === selected ? 'true' : 'false', title: s.name, onclick: () => { if (s.id === selected) return; selected = s.id; renderChips(); drop(); mount(); } }, s.name)),
    rest ? h('button', { class: 'chip pv-more', type: 'button', onclick: () => { all = true; renderChips(); } }, `więcej (${rest})`) : '');
    const t = target();
    if (t.src) { open.href = t.src; open.hidden = false; }
    else { open.href = previewSrc(app.key, selected); open.hidden = !!t.srcdoc; }
  };
  renderChips();
  sec.addEventListener('toggle', () => { if (sec.open) io(); else drop(); });
  // the iframe is created when the section is on screen (a folded bottom sheet hides it), and goes when it leaves the page
  const watch = new IntersectionObserver((es) => { if (es.some((x) => x.isIntersecting)) mount(); });
  const io = () => { watch.disconnect(); watch.observe(stage); };
  requestAnimationFrame(() => { if (sec.isConnected) io(); });
  // the panel removes the iframe when the card goes (Panel.show / hide); the rest lets go here
  sec.addEventListener('pv-gone', () => { drop(); watch.disconnect(); });
  return sec;
}
