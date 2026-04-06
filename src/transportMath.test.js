import { describe, expect, it } from 'vitest';
import { computeFadeGain, computeHardEnd, shouldEnterVamp } from './transportMath';

describe('transport math', () => {
  it('computes hard end', () => {
    expect(computeHardEnd(100, 10)).toBe(90);
  });

  it('enters vamp only when enabled', () => {
    expect(shouldEnterVamp(10, true, 5, 10)).toBe(true);
    expect(shouldEnterVamp(10, false, 5, 10)).toBe(false);
  });

  it('computes fade-in and fade-out gain', () => {
    expect(computeFadeGain(1, 0, 10, 2, 2)).toBeCloseTo(0.5, 3);
    expect(computeFadeGain(9.5, 0, 10, 2, 2)).toBeCloseTo(0.25, 3);
    expect(computeFadeGain(5, 0, 10, 2, 2)).toBe(1);
  });
});
