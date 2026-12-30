// The clean map: what stands over the map by default and what each layer adds (logic/mapLayers.ts).
import { describe, expect, it } from 'vitest';
import {
  LAYERS_DEFAULT, LAYERS_KEY, lensForQuality, markerShown, offeredLenses, readLayers, reviewEvents, siteFamily, turnEventShown, shownWork, walkStops, writeLayers,
} from '../src/logic/mapLayers';
import { INSIGHT_LENSES, LENSES } from '../src/logic/lens';
import { MARKER_PRIO, type MarkerKind } from '../src/logic/insights';
import type { SiteStatus, Stop } from '../src/types';

const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m }; };
const stop = (id: string, kind: Stop['kind']): Stop => ({
  id, kind, title: id, reason: 'r', areaId: null, buildingId: null, flowId: null, prId: null, decisionId: null, actions: ['look'], rating: null,
});
const off = { ...LAYERS_DEFAULT }, quality = { ...LAYERS_DEFAULT, quality: true }, agents = { ...LAYERS_DEFAULT, agents: true };

describe('layers are off by default and remembered', () => {
  it('starts with every layer off', () => {
    expect(readLayers(null)).toEqual({ quality: false, deps: false, agents: false, foreign: false });
    expect(readLayers(mem())).toEqual(LAYERS_DEFAULT);
  });
  it('reads back what was written, ignores junk', () => {
    const s = mem();
    writeLayers(s, { quality: true, deps: false, agents: true, foreign: false });
    expect(readLayers(s)).toEqual({ quality: true, deps: false, agents: true, foreign: false });
    s.setItem(LAYERS_KEY, '{"quality":"yes","deps":true}');
    expect(readLayers(s)).toEqual({ quality: false, deps: true, agents: false, foreign: false });
    s.setItem(LAYERS_KEY, 'not json');
    expect(readLayers(s)).toEqual(LAYERS_DEFAULT);
  });
});

describe('open PRs: problem or work in progress', () => {
  it('splits the statuses', () => {
    const problem: SiteStatus[] = ['waiting-owner', 'ci-failing', 'conflict'];
    const work: SiteStatus[] = ['fixing', 'in-review', 'ready', 'open'];
    for (const s of problem) expect(siteFamily(s)).toBe('problem');
    for (const s of work) expect(siteFamily(s)).toBe('work');
  });
  it('work stands below problems and above the watch dots in the declutter', () => {
    expect(MARKER_PRIO.site > MARKER_PRIO.work && MARKER_PRIO.work > MARKER_PRIO.watch).toBe(true);
  });
});

describe('markers on the default map', () => {
  it('shows only decisions, problems and work without "Jakość kodu"', () => {
    const kinds: MarkerKind[] = ['decision', 'critical', 'site', 'bad', 'work', 'watch'];
    expect(kinds.filter((k) => markerShown(k, off))).toEqual(['decision', 'site', 'work']);
    expect(kinds.filter((k) => markerShown(k, quality))).toEqual(kinds);
  });
});

describe('the walk', () => {
  const all = [stop('d', 'decision'), stop('c', 'critical-area'), stop('f', 'flow'), stop('s', 'site'), stop('t', 'agent-trouble'), stop('x', 'spot-check')];
  it('keeps only the owner\'s steps without "Jakość kodu"', () => {
    expect(walkStops(all, off).map((s) => s.id)).toEqual(['d', 's', 't']);
    expect(walkStops([stop('c', 'critical-area')], off)).toEqual([]);
  });
  it('keeps every stop with the layer', () => { expect(walkStops(all, quality)).toBe(all); });
});

describe('lenses and "Jakość kodu"', () => {
  it('on brings the criticality colouring unless another lens was picked; off takes it away', () => {
    expect(lensForQuality(true, 'kind')).toBe('critical');
    expect(lensForQuality(true, 'size')).toBe('size');
    expect(lensForQuality(false, 'critical')).toBe('kind');
    expect(lensForQuality(false, 'complexity')).toBe('complexity');
  });
  it('offers "Krytyczność" only with the layer, the insight lenses only with insights', () => {
    const ids = (l: { id: string }[]) => l.map((x) => x.id);
    expect(ids(offeredLenses(INSIGHT_LENSES, LENSES, true, off))).toEqual(['agents', ...ids(LENSES)]);
    expect(ids(offeredLenses(INSIGHT_LENSES, LENSES, true, quality))).toEqual(['critical', 'agents', ...ids(LENSES)]);
    expect(ids(offeredLenses(INSIGHT_LENSES, LENSES, false, quality))).toEqual(ids(LENSES));
  });
});

describe('bubbles of a turn', () => {
  const ev = (id: string, source: 'review' | 'agent' | 'smell' | 'codemap', verdict: 'confirmed' | 'refuted' | null = null) => ({ id, source, verdict });
  it('keeps review findings, hides observations and refuted findings until "Praca agentów"', () => {
    expect(turnEventShown(ev('a', 'review'), off)).toBe(true);
    expect(turnEventShown(ev('b', 'review', 'confirmed'), off)).toBe(true);
    expect(turnEventShown(ev('c', 'review', 'refuted'), off)).toBe(false);
    expect(turnEventShown(ev('d', 'agent'), off)).toBe(false);
    expect(turnEventShown(ev('c', 'review', 'refuted'), agents)).toBe(true);
    expect(turnEventShown(ev('d', 'agent'), agents)).toBe(true);
  });
  it('a selected event keeps its bubble', () => { expect(turnEventShown(ev('d', 'agent'), off, 'd')).toBe(true); });
  it('code smells of the changed buildings stand only with "Jakość kodu"', () => {
    expect(turnEventShown(ev('s', 'smell'), off)).toBe(false);
    expect(turnEventShown(ev('s', 'smell'), agents)).toBe(false);
    expect(turnEventShown(ev('s', 'smell'), quality)).toBe(true);
    expect(turnEventShown(ev('s', 'smell'), off, 's')).toBe(true);
    expect(turnEventShown(ev('m', 'codemap'), off)).toBe(true);
    const all = [ev('a', 'review'), ev('s', 'smell'), ev('m', 'codemap')];
    expect(reviewEvents(all, off).map((e) => e.id)).toEqual(['a', 'm']);
    expect(reviewEvents(all, quality).map((e) => e.id)).toEqual(['a', 's', 'm']);
  });
});

describe('"Cudze"', () => {
  const ins = { sites: [{ prId: '1', foreign: false }, { prId: '2', foreign: true }], decisions: [{ id: 'a', foreign: true }, { id: 'b', foreign: false }] } as unknown as Parameters<typeof shownWork>[0];
  it("hides other people's PRs and takeover questions until the layer is on", () => {
    const s = shownWork(ins, off);
    expect([s.sites.map((x) => x.prId), s.decisions.map((x) => x.id)]).toEqual([['1'], ['b']]);
    expect(shownWork(ins, { foreign: true })).toBe(ins);
  });
});
