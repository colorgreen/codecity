import { describe, expect, it } from 'vitest';
import { crowded } from '../src/ui/changeClusters';

describe('crowded change markers', () => {
  it('one pair of neighbours among spread markers is not a blob', () => {
    const pts = [{ sx: 0, sy: 0 }, { sx: 10, sy: 0 }, { sx: 200, sy: 0 }, { sx: 400, sy: 0 }, { sx: 600, sy: 0 }];
    expect(crowded(pts)).toBe(false);
  });
  it('most markers touching is a blob', () => {
    expect(crowded([{ sx: 0, sy: 0 }, { sx: 10, sy: 0 }, { sx: 20, sy: 0 }, { sx: 500, sy: 0 }])).toBe(true);
  });
  it('markers off screen do not count', () => {
    expect(crowded([{ sx: 0, sy: 0 }, { sx: 5, sy: 0, visible: false }, { sx: 300, sy: 0 }])).toBe(false);
  });
});
