// "Zgłoś do Friday": the context chips, the transcript and request sent to Friday, why the window cannot send, and the
// Web Speech wrapper (with a fake recogniser).
import { describe, expect, it } from 'vitest';
import {
  BLOCKED, EMPTY, MAX_TRANSCRIPT, PREAMBLE, PROD_OFF, askBody, askChips, askEffect, askState, askTarget, composeTranscript, joinSpeech,
} from '../src/logic/ask';
import { normalizeStatus, type ProdStatus } from '../src/logic/prod';
import { SpeechInput, speechCtor, type RecognitionLike } from '../src/logic/speech';

const project = { name: 'Demo', ref: 'origin/main', sha: 'abcdef1234567890' };

describe('askChips', () => {
  it('a building with its estate, the class picked in the search and the PR of the turn', () => {
    const c = askChips({ project, pr: { id: '7', number: 7, title: 'Tagi' }, building: { path: 'app/api/x.py', area: 'app/api', city: 'app' }, symbol: { name: 'XService.run', line: 42 } });
    expect(c.map((x) => x.id)).toEqual(['project', 'pr', 'file', 'symbol']);
    expect(c.map((x) => x.label)).toEqual(['Projekt: Demo', 'PR #7', 'Plik: x.py', 'XService.run :42']);
    expect(c[0].text).toBe('projekt Demo (origin/main, abcdef1)');
    expect(c[2].text).toBe('plik app/api/x.py (osiedle app/api, wyspa app)');
    expect(c[3].text).toBe('klasa lub funkcja XService.run w linii 42');
  });

  it('an estate, an endpoint with its caller, lines of the inside view, a shape, a flow, an event', () => {
    expect(askChips({ area: { path: 'app/api', city: 'app', buildings: 12 } })[0].text).toBe('osiedle app/api (12 budynków, wyspa app)');
    expect(askChips({ area: { path: 'app', city: null, buildings: 3 } })[0].text).toBe('osiedle app (3 budynki)');
    const ep = askChips({ endpoint: { method: 'GET', path: '/api/items', fn: 'list_items', file: 'app/api/items.py' }, caller: { file: 'web/src/items.ts' } });
    expect(ep.map((x) => x.text)).toEqual(['endpoint GET /api/items (funkcja list_items w pliku app/api/items.py)', 'wywołanie z pliku web/src/items.ts']);
    expect(askChips({ lines: { from: 10, to: 20 } })[0]).toMatchObject({ label: 'Linie 10-20', text: 'linie 10-20' });
    expect(askChips({ lines: { from: 10, to: 10 } })[0].text).toBe('linia 10');
    expect(askChips({ shape: { name: 'Item', kind: 'encja', file: 'app/models.py', line: 5 } })[0].text).toBe('kształt danych Item (encja, app/models.py:5)');
    expect(askChips({ flow: { from: 'app/api', to: 'app/db' } })[0].text).toBe('zależność osiedla app/api od osiedla app/db');
    expect(askChips({ event: { title: 'Brak walidacji', file: 'a.py', line: null } })[0].text).toBe('uwaga „Brak walidacji” (a.py)');
    expect(askChips({ gate: { name: 'items', endpoints: 1, file: null } })[0].text).toBe('brama items (1 endpoint)');
    expect(askChips({})).toEqual([]);
  });

  it('no em dashes in anything sent to Friday', () => {
    const c = askChips({ project, building: { path: 'a/b.py', area: 'a', city: 'x' }, lines: { from: 1, to: 9 }, flow: { from: 'a', to: 'b' } });
    expect(composeTranscript(c, 'tekst')).not.toMatch(/—/);
  });
});

describe('transcript and request', () => {
  const chips = askChips({ project, building: { path: 'app/api/x.py', area: 'api', city: null } });

  it('the preamble of the chips left, an empty line, the text', () => {
    expect(composeTranscript(chips, '  Przenieś do services. ')).toBe(`${PREAMBLE}projekt Demo (origin/main, abcdef1); plik app/api/x.py (osiedle api).\n\nPrzenieś do services.`);
    expect(composeTranscript(chips.slice(1), 'x')).toBe(`${PREAMBLE}plik app/api/x.py (osiedle api).\n\nx`);
    expect(composeTranscript([], ' x ')).toBe('x');
  });

  it('the body has exactly app, transcript, source, draft', () => {
    const b = askBody('demo', chips, 'zrób', 'speech', true);
    expect(Object.keys(b)).toEqual(['app', 'transcript', 'source', 'draft']);
    expect(b).toMatchObject({ app: 'demo', source: 'speech', draft: true });
    expect(askBody(null, [], 'x', 'text', false).app).toBe('(nazwa projektu w Friday)');
  });

  it('the log target names the most precise object', () => {
    expect(askTarget(askChips({ project, building: { path: 'a/b.py', area: null, city: null }, symbol: { name: 'f', line: 3 } }))).toBe('file:a/b.py#f:3');
    expect(askTarget(askChips({ project, building: { path: 'a/b.py', area: 'a', city: null } }))).toBe('file:a/b.py');
    expect(askTarget(askChips({ area: { path: 'app/api', city: null, buildings: 1 } }))).toBe('area:app/api');
    expect(askTarget(askChips({ project }))).toBe('project');
  });

  it('what Friday does: typed text only files the issue, dictation is ordered at once, a draft first', () => {
    expect(askEffect('text', false)).toMatch(/czeka w Friday/);
    expect(askEffect('speech', false)).toMatch(/od razu zleca/);
    expect(askEffect('text', true)).toMatch(/szkic implementacji/);
  });

  it('joins recognised phrases', () => {
    expect(joinSpeech('', 'przenieś to')).toBe('Przenieś to');
    expect(joinSpeech('Przenieś to', 'do services')).toBe('Przenieś to do services');
    expect(joinSpeech('Ala ', 'kot')).toBe('Ala kot');
    expect(joinSpeech('Ala', '  ')).toBe('Ala');
  });
});

describe('askState', () => {
  const st = (o: Partial<ProdStatus> = {}): ProdStatus => ({ available: true, reason: null, guiUrl: null, costs: {}, history: [], app: 'demo', ask: { enabled: true, reason: null, blocked: false }, ...o });
  const base = { status: st(), projectAsk: true, prodOn: true, text: 'zrób to', chips: [], busy: false };

  it('sends only in prod mode with text', () => {
    expect(askState(base)).toEqual({ canSend: true, reason: null, detail: null });
    expect(askState({ ...base, text: '   ' })).toMatchObject({ canSend: false, reason: EMPTY });
    expect(askState({ ...base, busy: true }).canSend).toBe(false);
    expect(askState({ ...base, text: 'x'.repeat(MAX_TRANSCRIPT + 1) }).canSend).toBe(false);
  });

  it('prod off: a preview with the reason (and what to do when the switch is just off)', () => {
    expect(askState({ ...base, prodOn: false })).toEqual({ canSend: false, reason: PROD_OFF, detail: 'Włącz „Tryb prod” w rogu ekranu, żeby wysłać.' });
    const off = st({ available: false, reason: 'Tryb prod wyłączony w konfiguracji', ask: { enabled: false, reason: 'Tryb prod wyłączony w konfiguracji', blocked: false } });
    expect(askState({ ...base, prodOn: false, status: off })).toEqual({ canSend: false, reason: PROD_OFF, detail: 'Tryb prod wyłączony w konfiguracji' });
    expect(askState({ ...base, prodOn: false, status: null })).toMatchObject({ canSend: false, reason: PROD_OFF });
  });

  it('a discreet project is blocked, prod mode or not', () => {
    const blocked = st({ ask: { enabled: false, reason: 'x', blocked: true } });
    expect(askState({ ...base, status: blocked })).toMatchObject({ canSend: false, reason: BLOCKED });
    expect(askState({ ...base, prodOn: false, status: null, projectAsk: false })).toMatchObject({ canSend: false, reason: BLOCKED });
  });

  it('the server says no (no app name)', () => {
    expect(askState({ ...base, status: st({ ask: { enabled: false, reason: 'ustaw friday_app', blocked: false } }) })).toMatchObject({ canSend: false, reason: 'ustaw friday_app' });
  });

  it('normalizeStatus reads app and ask (absent from older servers)', () => {
    expect(normalizeStatus({ available: true, app: 'demo', ask: { enabled: false, reason: 'r', blocked: true } })).toMatchObject({ app: 'demo', ask: { enabled: false, reason: 'r', blocked: true } });
    expect(normalizeStatus({ available: true })).toMatchObject({ app: null, ask: null });
  });
});

class FakeRec implements RecognitionLike {
  static last: FakeRec | null = null;
  lang = ''; continuous = false; interimResults = false; starts = 0; stopped = false;
  onstart: RecognitionLike['onstart'] = null; onresult: RecognitionLike['onresult'] = null; onerror: RecognitionLike['onerror'] = null; onend: RecognitionLike['onend'] = null;
  constructor() { FakeRec.last = this; }
  start() { this.starts++; this.onstart?.(); }
  stop() { this.stopped = true; this.onend?.(); }
  abort() { this.stopped = true; }
  say(parts: [string, boolean][]) { this.onresult?.({ resultIndex: 0, results: parts.map(([t, f]) => ({ isFinal: f, 0: { transcript: t } })) }); }
}

describe('SpeechInput', () => {
  const hooks = () => {
    const log = { final: [] as string[], interim: [] as string[], errors: [] as string[], states: [] as boolean[] };
    return { log, h: { onFinal: (t: string) => log.final.push(t), onInterim: (t: string) => log.interim.push(t), onError: (m: string) => log.errors.push(m), onState: (s: boolean) => log.states.push(s) } };
  };

  it('finds the recogniser (standard or webkit) or none', () => {
    expect(speechCtor({})).toBeNull();
    expect(speechCtor({ webkitSpeechRecognition: FakeRec })).toBe(FakeRec);
    expect(speechCtor(undefined)).toBeNull();
    expect(new SpeechInput(null, hooks().h).supported).toBe(false);
  });

  it('Polish, continuous, interim live, finals out, restarted after silence, the last interim kept on stop', () => {
    const { log, h } = hooks();
    const s = new SpeechInput(FakeRec, h);
    s.start();
    const r = FakeRec.last!;
    expect([r.lang, r.continuous, r.interimResults, s.listening]).toEqual(['pl-PL', true, true, true]);
    r.say([['przenieś', false]]);
    expect(log.interim.at(-1)).toBe('przenieś');
    r.say([['przenieś ten plik', true], ['do', false]]);
    expect(log.final).toEqual(['przenieś ten plik']);
    r.onend!();                          // the browser ended the session after silence: started again, interim kept
    expect(r.starts).toBe(2);
    expect(log.final).toEqual(['przenieś ten plik', 'do']);
    r.say([['services', false]]);
    s.stop();
    expect(log.final.at(-1)).toBe('services');
    expect(s.listening).toBe(false);
    expect(log.states).toEqual([true, false]);
  });

  it('errors: a denied mic stops with a Polish message; silence is not an error; abort drops the interim', () => {
    const { log, h } = hooks();
    const s = new SpeechInput(FakeRec, h);
    s.start();
    FakeRec.last!.onerror!({ error: 'no-speech' });
    expect(log.errors).toEqual([]);
    FakeRec.last!.onerror!({ error: 'not-allowed' });
    expect(log.errors[0]).toMatch(/mikrofonu/);
    FakeRec.last!.onend!();
    expect(s.listening).toBe(false);
    s.start();
    FakeRec.last!.say([['niedokończone', false]]);
    s.abort();
    expect(log.final).toEqual([]);
    expect(s.listening).toBe(false);
  });
});
