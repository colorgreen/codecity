import { describe, expect, it } from 'vitest';
import { clampPanelW, defaultPanelW, dragPanelW, panelWidth, PANEL_KEY, savePanelW, storedPanelW } from '../src/logic/panelWidth';

const memory = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m }; };

describe('right panel width', () => {
  it('defaults to about 30% of the window, clamped to 480..720', () => {
    expect(defaultPanelW(1920)).toBe(576);
    expect(defaultPanelW(1280)).toBe(480);
    expect(defaultPanelW(3000)).toBe(720);
    // a narrow desktop window: never past 60% of it
    expect(defaultPanelW(700)).toBe(420);
  });
  it('a drag stays between 360 px and 60% of the window', () => {
    expect(clampPanelW(200, 1600)).toBe(360);
    expect(clampPanelW(1200, 1600)).toBe(960);
    expect(clampPanelW(500.4, 1600)).toBe(500);
    // the right edge stays, the pointer is the new left edge
    expect(dragPanelW(1592, 1000, 1600)).toBe(592);
    expect(dragPanelW(1592, 100, 1600)).toBe(960);
  });
  it('remembers the chosen width and clamps it to the window it is used in', () => {
    const s = memory();
    expect(panelWidth(s, 1920)).toBe(576);
    savePanelW(s, 640.2);
    expect(s.m.get(PANEL_KEY)).toBe('640');
    expect(storedPanelW(s)).toBe(640);
    expect(panelWidth(s, 1920)).toBe(640);
    expect(panelWidth(s, 900)).toBe(540);
    savePanelW(s, null);
    expect(panelWidth(s, 1920)).toBe(576);
    s.setItem(PANEL_KEY, 'zły');
    expect(panelWidth(s, 1920)).toBe(576);
    expect(panelWidth(null, 1920)).toBe(576);
  });
});
