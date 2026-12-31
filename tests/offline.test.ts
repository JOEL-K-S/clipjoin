import { describe, expect, it } from 'vitest';
import { offlineRegistrationTiming } from '../src/offline';

describe('offlineRegistrationTiming', () => {
  it('registers immediately on a fast connection and capable device', () => {
    expect(
      offlineRegistrationTiming({ effectiveType: '4g', hardwareConcurrency: 8, deviceMemory: 8 }),
    ).toBe('immediate');
    expect(offlineRegistrationTiming({ downlink: 25, hardwareConcurrency: 4 })).toBe('immediate');
  });

  it('defers to idle time on slow connections', () => {
    expect(offlineRegistrationTiming({ effectiveType: '2g', hardwareConcurrency: 8 })).toBe('idle');
    expect(offlineRegistrationTiming({ effectiveType: 'slow-2g' })).toBe('idle');
    expect(offlineRegistrationTiming({ effectiveType: '3g', downlink: 0.2 })).toBe('idle');
  });

  it('respects data-saver even on a fast connection', () => {
    expect(offlineRegistrationTiming({ effectiveType: '4g', saveData: true })).toBe('idle');
  });

  it('defers on weak devices even with fast internet', () => {
    expect(offlineRegistrationTiming({ effectiveType: '4g', hardwareConcurrency: 2 })).toBe('idle');
    expect(offlineRegistrationTiming({ effectiveType: '4g', deviceMemory: 1 })).toBe('idle');
  });

  it('registers after load when signals are middling or unknown', () => {
    expect(offlineRegistrationTiming({ effectiveType: '3g', downlink: 1.5 })).toBe('after-load');
    // Safari/Firefox expose no connection info; capable device still registers.
    expect(offlineRegistrationTiming({ hardwareConcurrency: 6 })).toBe('after-load');
    expect(offlineRegistrationTiming({})).toBe('after-load');
  });

  it('unknown device signals never count as slow', () => {
    expect(offlineRegistrationTiming({ effectiveType: '4g' })).toBe('immediate');
  });
});
