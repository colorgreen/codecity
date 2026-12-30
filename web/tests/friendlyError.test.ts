import { describe, expect, it } from 'vitest';
import { friendlyError } from '../src/app/turn';
import { ApiError } from '../src/data/source';

describe('friendlyError', () => {
  const turn = { budget: { crews: 3 } } as never;
  it('explains the crew limit in Polish', () => {
    expect(friendlyError(new ApiError('crew_limit', 'x', 409), turn)).toContain('Najwyżej 3 uwagi do poprawy');
  });
  it('explains undecided events and phase errors', () => {
    expect(friendlyError(new ApiError('undecided', 'x', 409), null)).toContain('zdecyduj');
    expect(friendlyError(new ApiError('phase_locked', 'x', 409), null)).toContain('Zmień decyzje');
  });
  it('falls back to the server message', () => {
    expect(friendlyError(new ApiError('other', 'Komunikat serwera', 500), null)).toBe('Komunikat serwera');
  });
});
