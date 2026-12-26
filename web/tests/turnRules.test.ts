import { describe, expect, it } from 'vitest';
import { FixtureSource, type KV } from '../src/data/fixtureSource';
import { canFinish, crewsLeft, needsDecision } from '../src/logic/turnRules';

const mem = (): KV => { const m = new Map<string, string>(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) }; };

describe('turn rules in fixture mode', () => {
  it('plays a whole turn with the crew limit', async () => {
    const src = new FixtureSource(mem());
    let t = await src.turn('kramik', 'pr-42');
    expect(t.phase).toBe('build');
    expect(t.events.length).toBeGreaterThanOrEqual(6);
    expect(t.steps.length).toBeGreaterThanOrEqual(5);
    t = await src.phase('kramik', 'pr-42', 'inspect');
    const open = needsDecision(t);
    expect(open).not.toContain('ev-6'); // refuted
    for (const id of open.slice(0, 3)) t = await src.decide('kramik', 'pr-42', id, 'fix');
    expect(crewsLeft(t)).toBe(0);
    await expect(src.decide('kramik', 'pr-42', open[3], 'fix')).rejects.toMatchObject({ code: 'no_crews' });
    // re-setting an event that is already "fix" does not need a new crew
    t = await src.decide('kramik', 'pr-42', open[0], 'fix');
    await expect(src.phase('kramik', 'pr-42', 'result')).rejects.toMatchObject({ code: 'undecided' });
    t = await src.decide('kramik', 'pr-42', open[3], 'defer');
    for (const id of open.slice(4)) t = await src.decide('kramik', 'pr-42', id, 'accept');
    expect(canFinish(t)).toBe(true);
    expect(t.summary).toEqual({ fixed: 3, deferred: 1, accepted: open.length - 4, open: 0, crewsUsed: 3 });
    t = await src.phase('kramik', 'pr-42', 'result');
    await expect(src.decide('kramik', 'pr-42', open[0], null)).rejects.toMatchObject({ code: 'phase' });
    t = await src.phase('kramik', 'pr-42', 'accepted');
    expect(t.phase).toBe('accepted');
    t = await src.reset('kramik', 'pr-42');
    expect(t.phase).toBe('build');
    expect(t.decisions).toEqual({});
  });

  it('clears a decision with null and refuses skipping phases', async () => {
    const src = new FixtureSource(mem());
    let t = await src.decide('kramik', 'pr-42', 'ev-1', 'fix');
    expect(t.summary.crewsUsed).toBe(1);
    t = await src.decide('kramik', 'pr-42', 'ev-1', null);
    expect(t.decisions).toEqual({});
    await expect(src.phase('kramik', 'pr-42', 'result')).rejects.toMatchObject({ code: 'bad_phase' });
  });

  it('persists decisions between source instances', async () => {
    const kv = mem();
    await new FixtureSource(kv).decide('kramik', 'pr-42', 'ev-2', 'defer');
    const t = await new FixtureSource(kv).turn('kramik', 'pr-42');
    expect(t.decisions).toEqual({ 'ev-2': 'defer' });
  });
});
