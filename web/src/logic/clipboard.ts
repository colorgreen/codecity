// Copy text to the clipboard. The async Clipboard API exists only in secure contexts (https or localhost); the demo
// is served over plain http on a tailnet address, so a hidden textarea + execCommand('copy') is the real path there.
// The environment is injected so both paths are testable without a browser.

export interface ClipboardEnv {
  clipboard?: { writeText(text: string): Promise<void> } | null;
  secure: boolean;
  doc: Pick<Document, 'createElement' | 'execCommand' | 'activeElement'> & { body: Pick<HTMLElement, 'append'> };
}

export type CopyResult = 'clipboard' | 'fallback' | 'failed';

function browserEnv(): ClipboardEnv {
  return { clipboard: navigator.clipboard ?? null, secure: !!window.isSecureContext, doc: document };
}

/** Copy `text`; resolves to the path that worked. */
export async function copyText(text: string, env: ClipboardEnv = browserEnv()): Promise<CopyResult> {
  if (env.secure && env.clipboard) {
    try { await env.clipboard.writeText(text); return 'clipboard'; } catch { /* permission denied: try the fallback */ }
  }
  return fallbackCopy(text, env.doc) ? 'fallback' : 'failed';
}

/** Select the text in an off-screen textarea and run the legacy copy command; focus returns where it was. */
export function fallbackCopy(text: string, doc: ClipboardEnv['doc']): boolean {
  const prev = doc.activeElement as HTMLElement | null;
  const ta = doc.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.setAttribute('aria-hidden', 'true');
  ta.style.position = 'fixed';
  ta.style.top = '0';
  ta.style.left = '-9999px';
  ta.style.opacity = '0';
  doc.body.append(ta);
  let ok = false;
  try {
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, text.length);
    ok = doc.execCommand('copy');
  } catch {
    ok = false;
  } finally {
    ta.remove();
    prev?.focus?.();
  }
  return ok;
}
