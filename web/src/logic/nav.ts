// The one way back from everything that takes over the map (docs/contract.md, "Navigation: one way back"). A view (a
// process, a pull request, the walk, the chronicle; later the estate split plan) is entered over the plain map. The
// map as it was (camera, selection, layers, lens) is kept once, when the first view is entered, and it comes back with
// "← Mapa", one Esc or the browser's Back. A view opened from the walk or the chronicle waits on top of it: the bar's
// back step returns to the one below. Pure (no DOM): app/nav.ts wires the history, the bar and the controllers.

/** One view on the stack: its kind and its subject (a PR id, a process id; null for the walk and the chronicle). */
export interface ViewRef { kind: string; id: string | null }

/** Views that something else can be opened over (it waits and comes back with the back step). */
export const HOSTS: ReadonlySet<string> = new Set(['tour', 'chronicle']);

/** What entering a view does: the first one over the map, the same view with another subject, back down to the same
 *  view waiting lower (the views over it leave), a view over a host, or one view in place of another. */
export type EnterPlan = 'first' | 'same' | 'unwind' | 'over' | 'replace';

export function planEnter(stack: readonly ViewRef[], kind: string, hosts: ReadonlySet<string> = HOSTS): EnterPlan {
  const top = stack[stack.length - 1];
  if (!top) return 'first';
  if (top.kind === kind) return 'same';
  if (stack.some((v) => v.kind === kind)) return 'unwind';
  if (hosts.has(top.kind) && !hosts.has(kind)) return 'over';
  return 'replace';
}

/** The stack of views and the map kept under them. `S` is whatever the app keeps of the map (camera, selection...). */
export class NavStack<S> {
  private s: ViewRef[] = [];
  snapshot: S | null = null;

  get views(): readonly ViewRef[] { return this.s; }
  get top(): ViewRef | null { return this.s[this.s.length - 1] ?? null; }
  get active(): boolean { return this.s.length > 0; }
  has(kind: string): boolean { return this.s.some((v) => v.kind === kind); }

  /**
   * Enter a view. `exited`: views that left the map, top first (their state is cleared); `suspended`: the one now
   * waiting under it; `resumed`: the view itself when it was waiting lower down (the views over it left).
   */
  enter(ref: ViewRef, capture: () => S): { plan: EnterPlan; exited: ViewRef[]; suspended: ViewRef | null; resumed: ViewRef | null } {
    const plan = planEnter(this.s, ref.kind);
    const out = { plan, exited: [] as ViewRef[], suspended: null as ViewRef | null, resumed: null as ViewRef | null };
    if (plan === 'first') { this.snapshot = capture(); this.s = [{ ...ref }]; return out; }
    if (plan === 'same') { this.s[this.s.length - 1] = { ...ref }; return out; }
    if (plan === 'unwind') {
      const i = this.s.findIndex((v) => v.kind === ref.kind);
      out.exited = this.s.splice(i + 1).reverse();
      this.s[i] = { ...ref };
      out.resumed = this.s[i];
      return out;
    }
    if (plan === 'over') { out.suspended = this.top; this.s.push({ ...ref }); return out; }
    out.exited = [this.s.pop()!];
    this.s.push({ ...ref });
    return out;
  }

  /** The bar's back step: the top view leaves; the view under it comes back, or with none the map (`restore`). */
  back(): { exited: ViewRef | null; resumed: ViewRef | null; restore: S | null } {
    const exited = this.s.pop() ?? null;
    if (!exited) return { exited: null, resumed: null, restore: null };
    if (this.s.length) return { exited, resumed: this.top, restore: null };
    return { exited, resumed: null, restore: this.take() };
  }

  /** "← Mapa": every view leaves (top first) and the map comes back. */
  home(): { exited: ViewRef[]; restore: S | null } {
    const exited = [...this.s].reverse();
    this.s = [];
    return { exited, restore: exited.length ? this.take() : null };
  }

  /** A view closed by its own control (its key, "Wróć do mapy"): it and every view over it leave. */
  close(kind: string): { exited: ViewRef[]; resumed: ViewRef | null; restore: S | null } {
    const i = this.s.findIndex((v) => v.kind === kind);
    if (i < 0) return { exited: [], resumed: null, restore: null };
    const exited = this.s.slice(i).reverse();
    this.s = this.s.slice(0, i);
    if (this.s.length) return { exited, resumed: this.top, restore: null };
    return { exited, resumed: null, restore: this.take() };
  }

  /** A new project: everything is dropped, nothing comes back. */
  reset(): ViewRef[] { const out = [...this.s].reverse(); this.s = []; this.snapshot = null; return out; }

  private take(): S | null { const s = this.snapshot; this.snapshot = null; return s; }
}

/** The bar's back step: to the view waiting under the top one, or to the list the top view was picked from. */
export function backStep(stack: readonly ViewRef[], list: string | null): { to: 'view' | 'list'; kind: string } | null {
  const top = stack[stack.length - 1];
  if (!top) return null;
  if (stack.length > 1) return { to: 'view', kind: stack[stack.length - 2].kind };
  return list && list === top.kind ? { to: 'list', kind: list } : null;
}

// -- the browser's history --------------------------------------------------------------------------------------------

/** URL parameters that belong to a view (`sel` too when it points into a PR: a change, a finding). */
export const VIEW_PARAMS = ['pr', 'view', 'uc'] as const;

/** The view a URL opens: a pull request wins over a process. */
export function urlView(search: string): ViewRef | null {
  const q = new URLSearchParams(search);
  const pr = q.get('pr');
  if (pr) return { kind: 'pr', id: pr };
  const uc = q.get('uc');
  return uc ? { kind: 'uc', id: uc } : null;
}

/** The plain map under a deep link into a view: the view's parameters go, and so does a selection inside a PR. */
export function mapSearch(search: string): string {
  const q = new URLSearchParams(search);
  const inPr = !!q.get('pr');
  for (const k of VIEW_PARAMS) q.delete(k);
  if (inPr) q.delete('sel');
  const s = q.toString();
  return s ? '?' + s : '';
}

/**
 * What a `popstate` means. `expected`: the app went back itself (it left the view by "← Mapa" and steps back over the
 * entry it pushed), nothing to do. Otherwise Back while a view is on leaves it; a step forward onto a view's URL with
 * no view on opens it again.
 */
export function popAction(active: boolean, expected: boolean, url: ViewRef | null): 'ignore' | 'leave' | 'open' {
  if (expected) return 'ignore';
  if (active) return 'leave';
  return url ? 'open' : 'ignore';
}
