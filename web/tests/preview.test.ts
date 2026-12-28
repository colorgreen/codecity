import { describe, expect, it } from 'vitest';
import { storyChips, storyEvent, PREVIEW_SANDBOX } from '../src/ui/cards/preview';
import { previewSrc } from '../src/data/source';
import { fixturePreviewPage } from '../src/data/fixtureHomesteads';

describe('previews', () => {
  it('the Storybook page of a story', () => {
    expect(previewSrc('ksef', 'komponenty-sortbutton--cykl-kliknięć')).toBe('preview/ksef/iframe.html?id=komponenty-sortbutton--cykl-klikni%C4%99%C4%87&viewMode=story');
  });
  it('reads the Storybook channel: rendered, failed, or nothing', () => {
    const msg = (type: string) => JSON.stringify({ key: 'storybook-channel', event: { type, args: [] } });
    expect(storyEvent(msg('storyRendered'))).toBe('rendered');
    for (const t of ['storyErrored', 'storyThrewException', 'storyMissing']) expect(storyEvent(msg(t))).toBe('error');
    expect(storyEvent(msg('setCurrentStory'))).toBeNull();
    expect(storyEvent({ key: 'storybook-channel', event: { type: 'storyRendered' } })).toBe('rendered');
    expect(storyEvent('not json')).toBeNull();
    expect(storyEvent({ key: 'other', event: { type: 'storyRendered' } })).toBeNull();
  });
  it('shows six story chips, then "więcej (N)"; the selected one always shows', () => {
    const s = Array.from({ length: 9 }, (_, i) => ({ id: 's' + i, name: 'S' + i }));
    expect(storyChips(s, 's0', false)).toMatchObject({ rest: 3 });
    expect(storyChips(s, 's0', false).shown).toHaveLength(6);
    expect(storyChips(s, 's8', false).shown.map((x) => x.id)).toContain('s8');
    expect(storyChips(s, 's0', true)).toMatchObject({ rest: 0 });
    expect(storyChips(s.slice(0, 4), 's0', false).shown).toHaveLength(4);
  });
  it('the sandbox runs scripts without the app\'s origin', () => {
    expect(PREVIEW_SANDBOX).toBe('allow-scripts');
    expect(PREVIEW_SANDBOX).not.toContain('allow-same-origin');
  });
  it('the fixture\'s pages say on the channel whether the story rendered', () => {
    expect(fixturePreviewPage('ui-button--glowny')).toContain('storyRendered');
    expect(fixturePreviewPage('ui-button--zepsuty')).toContain('storyErrored');
  });
});
