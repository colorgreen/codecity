// Bottom sheets on phones: dragging the handle down moves the sheet with the finger; far or fast enough closes it
// (logic/layout.ts sheetRelease), otherwise it springs back. A plain tap on the handle is left to its click handler.
import { sheetRelease } from '../logic/layout';

export function dragToClose(sheet: HTMLElement, handle: HTMLElement, onClose: () => void): void {
  let start: { y: number; t: number; id: number } | null = null;
  let dy = 0;
  handle.addEventListener('pointerdown', (e) => {
    if (!document.body.classList.contains('compact')) return;
    start = { y: e.clientY, t: performance.now(), id: e.pointerId };
    dy = 0;
    handle.setPointerCapture(e.pointerId);
  });
  handle.addEventListener('pointermove', (e) => {
    if (!start || e.pointerId !== start.id) return;
    dy = Math.max(0, e.clientY - start.y);
    if (dy > 4) { sheet.style.transition = 'none'; sheet.style.transform = `translateY(${dy}px)`; }
  });
  const end = (e: PointerEvent) => {
    if (!start || e.pointerId !== start.id) return;
    const v = dy / Math.max(1, performance.now() - start.t);
    const moved = dy > 4;
    start = null;
    sheet.style.transition = '';
    sheet.style.transform = '';
    if (!moved) return;
    // a drag is not a tap: swallow the click that follows
    const swallow = (c: Event) => { c.stopImmediatePropagation(); c.preventDefault(); };
    handle.addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => handle.removeEventListener('click', swallow, { capture: true }), 400);
    if (sheetRelease(dy, v, sheet.offsetHeight) === 'close') onClose();
  };
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
}
