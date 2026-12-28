// Dictation with the browser's Web Speech API (SpeechRecognition / webkitSpeechRecognition), Polish. Continuous with
// interim results: the interim text is shown live, every final phrase goes to `onFinal`. The browser ends a session
// after silence or about a minute; while the owner keeps the mic on, it is started again. No DOM besides the ctor.

export interface RecognitionLike {
  lang: string; continuous: boolean; interimResults: boolean;
  onstart: (() => void) | null;
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void; stop(): void; abort(): void;
}
export type RecognitionCtor = new () => RecognitionLike;

/** The recogniser of this browser, or null (Firefox, older Safari): the mic button is hidden then. */
export function speechCtor(w: unknown = typeof window !== 'undefined' ? window : undefined): RecognitionCtor | null {
  const o = w as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor } | undefined;
  return o?.SpeechRecognition ?? o?.webkitSpeechRecognition ?? null;
}

const ERRORS: Record<string, string> = {
  'not-allowed': 'Brak dostępu do mikrofonu: zezwól na niego w przeglądarce.',
  'service-not-allowed': 'Przeglądarka nie pozwala tu na rozpoznawanie mowy.',
  network: 'Brak połączenia z usługą rozpoznawania mowy przeglądarki.',
  'audio-capture': 'Nie znaleziono mikrofonu.',
  'language-not-supported': 'Przeglądarka nie rozpoznaje mowy po polsku.',
};
const BENIGN = new Set(['no-speech', 'aborted']);

export interface SpeechHooks {
  onFinal(text: string): void;
  onInterim(text: string): void;
  onError(message: string): void;
  /** listening started or stopped (also when the browser gave up) */
  onState(listening: boolean): void;
}

export class SpeechInput {
  listening = false;
  private rec: RecognitionLike | null = null;
  private want = false;
  private interim = '';

  constructor(private Ctor: RecognitionCtor | null, private hooks: SpeechHooks, private lang = 'pl-PL') {}

  get supported(): boolean { return !!this.Ctor; }

  start(): void {
    if (!this.Ctor || this.want) return;
    const rec = new this.Ctor();
    rec.lang = this.lang;
    rec.continuous = true;
    rec.interimResults = true;
    rec.onstart = () => { if (!this.listening) { this.listening = true; this.hooks.onState(true); } };
    rec.onresult = (e) => {
      let next = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i], t = r[0].transcript.trim();
        if (!t) continue;
        if (r.isFinal) this.hooks.onFinal(t);
        else next = next ? next + ' ' + t : t;
      }
      this.interim = next;
      this.hooks.onInterim(next);
    };
    rec.onerror = (e) => {
      if (BENIGN.has(e.error)) return;
      this.want = false;
      this.hooks.onError(ERRORS[e.error] ?? `Błąd rozpoznawania mowy: ${e.error}`);
    };
    rec.onend = () => {
      this.flush();
      if (this.want) { try { rec.start(); return; } catch { this.want = false; } }   // silence or a time limit: keep listening
      this.rec = null;
      if (this.listening) { this.listening = false; this.hooks.onState(false); }
    };
    this.rec = rec;
    this.want = true;
    try { rec.start(); } catch (e) { this.want = false; this.rec = null; this.hooks.onError('Rozpoznawanie mowy nie ruszyło: ' + (e as Error).message); }
  }

  /** Stop listening; the last results still arrive (`onend` keeps an interim text that never became final). */
  stop(): void {
    this.want = false;
    this.rec?.stop();
  }

  /** Close the window: stop at once, drop what was not recognised yet. */
  abort(): void {
    this.want = false;
    this.interim = '';
    const r = this.rec;
    this.rec = null;
    if (r) { r.onresult = null; r.onend = null; r.onerror = null; r.abort(); }
    if (this.listening) { this.listening = false; this.hooks.onState(false); }
  }

  private flush(): void {
    if (this.interim) this.hooks.onFinal(this.interim);
    this.interim = '';
    this.hooks.onInterim('');
  }
}
