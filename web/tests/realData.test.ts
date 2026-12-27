import { describe, expect, it } from 'vitest';
import { isStrongShared, STRONG_SHARE } from '../src/logic/shared';

describe('strongly shared buildings', () => {
  it('marks only buildings used from many estates', () => {
    expect(isStrongShared({ usedBy: Array(STRONG_SHARE - 1).fill('a') })).toBe(false);
    expect(isStrongShared({ usedBy: Array(STRONG_SHARE).fill('a') })).toBe(true);
  });
});

