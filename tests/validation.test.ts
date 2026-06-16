import { describe, it, expect } from 'vitest';
import {
  tivePayloadSchema,
  validateBusinessRules,
  loadBusinessRuleConfig,
} from '../src/lib/validation/tive';

describe('tivePayloadSchema', () => {
  it('accepts the canonical sample payload', () => {
    const result = tivePayloadSchema.safeParse({
      EntityName: 'A571992',
      EntryTimeEpoch: 1739215646000,
      DeviceId: '863257063350583',
      DeviceName: 'A571992',
      Temperature: { Celsius: 10.08 },
      Location: { Latitude: 40.810562, Longitude: -73.879285 },
    });
    expect(result.success).toBe(true);
  });

  describe('Invalid payload: missing device identifiers — scenario A', () => {
    // Sample from the exercise: only DeviceName, no DeviceId
    it('rejects when DeviceId (IMEI) is missing', () => {
      const result = tivePayloadSchema.safeParse({
        EntryTimeEpoch: 1739215646000,
        DeviceName: 'A571992',
        Temperature: { Celsius: 10.0 },
        Location: { Latitude: 40.0, Longitude: -73.0 },
      });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues.some((i) => i.path.includes('DeviceId'))).toBe(true);
      }
    });
  });

  describe('Invalid payload: missing device identifiers — scenario B', () => {
    // Sample from the exercise: DeviceName is "Ship33CABOL" (not an IMEI),
    // no DeviceId. Both should fail.
    it('rejects when DeviceId is absent even if DeviceName looks like a shipment', () => {
      const result = tivePayloadSchema.safeParse({
        EntryTimeEpoch: 1739215646000,
        EntityName: 'A571992',
        DeviceName: 'Ship33CABOL',
        Temperature: { Celsius: 10.0 },
        Location: { Latitude: 40.0, Longitude: -73.0 },
      });
      expect(result.success).toBe(false);
    });
  });

  it('rejects invalid latitude (out of [-90, 90])', () => {
    const result = tivePayloadSchema.safeParse({
      EntryTimeEpoch: 1739215646000,
      EntityName: 'A571992',
      DeviceId: '863257063350583',
      DeviceName: 'A571992',
      Temperature: { Celsius: 10.0 },
      Location: { Latitude: 95.0, Longitude: -73.0 },
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(
        result.error.issues.some(
          (i) => i.path.join('.') === 'Location.Latitude'
        )
      ).toBe(true);
    }
  });

  it('rejects invalid longitude (out of [-180, 180])', () => {
    const result = tivePayloadSchema.safeParse({
      EntryTimeEpoch: 1739215646000,
      EntityName: 'A571992',
      DeviceId: '863257063350583',
      DeviceName: 'A571992',
      Temperature: { Celsius: 10.0 },
      Location: { Latitude: 40.0, Longitude: -200.0 },
    });
    expect(result.success).toBe(false);
  });

  it('rejects malformed IMEI (non-numeric)', () => {
    const result = tivePayloadSchema.safeParse({
      EntryTimeEpoch: 1739215646000,
      DeviceId: 'not-an-imei',
      DeviceName: 'A571992',
      Temperature: { Celsius: 10.0 },
      Location: { Latitude: 40.0, Longitude: -73.0 },
    });
    expect(result.success).toBe(false);
  });

  it('accepts null temperature (sensor failure case)', () => {
    const result = tivePayloadSchema.safeParse({
      EntryTimeEpoch: 1739215646000,
      DeviceId: '863257063350583',
      DeviceName: 'A571992',
      Temperature: { Celsius: null },
      Location: { Latitude: 40.0, Longitude: -73.0 },
    });
    expect(result.success).toBe(true);
  });
});

describe('validateBusinessRules', () => {
  const fixedNow = 1739215646000; // 2025-02-10T19:27:26Z
  const config = {
    maxFutureMs: 5 * 60 * 1000, // 5 minutes
    maxPastMs: 365 * 24 * 60 * 60 * 1000, // 1 year
    now: fixedNow,
  };

  function fixture(epochMs: number) {
    return tivePayloadSchema.parse({
      EntryTimeEpoch: epochMs,
      DeviceId: '863257063350583',
      DeviceName: 'A571992',
      Temperature: { Celsius: 10 },
      Location: { Latitude: 40, Longitude: -73 },
    });
  }

  it('accepts a current timestamp', () => {
    expect(validateBusinessRules(fixture(fixedNow), config)).toBeNull();
  });

  it('rejects a timestamp far in the future (2030 sample)', () => {
    // 1893456000000 is 2030-01-01
    const result = validateBusinessRules(fixture(1893456000000), config);
    expect(result).not.toBeNull();
    expect(result?.code).toBe('timestamp_in_future');
  });

  it('rejects a very old timestamp', () => {
    // 1609459200000 is 2021-01-01 — > 1 year before our fixed "now"
    const result = validateBusinessRules(fixture(1609459200000), config);
    expect(result).not.toBeNull();
    expect(result?.code).toBe('timestamp_too_old');
  });

  it('accepts within-window past timestamp (60s ago)', () => {
    expect(validateBusinessRules(fixture(fixedNow - 60000), config)).toBeNull();
  });

  it('accepts within-window future timestamp (clock skew)', () => {
    // 3 minutes in the future — within tolerance
    expect(validateBusinessRules(fixture(fixedNow + 3 * 60 * 1000), config)).toBeNull();
  });
});

describe('loadBusinessRuleConfig', () => {
  it('reads from env vars with sensible defaults', () => {
    const before = { future: process.env.MAX_FUTURE_TIMESTAMP_MINUTES, past: process.env.MAX_PAST_TIMESTAMP_DAYS };
    delete process.env.MAX_FUTURE_TIMESTAMP_MINUTES;
    delete process.env.MAX_PAST_TIMESTAMP_DAYS;
    try {
      const cfg = loadBusinessRuleConfig(1000);
      expect(cfg.maxFutureMs).toBe(5 * 60 * 1000);
      expect(cfg.maxPastMs).toBe(365 * 24 * 60 * 60 * 1000);
      expect(cfg.now).toBe(1000);
    } finally {
      if (before.future) process.env.MAX_FUTURE_TIMESTAMP_MINUTES = before.future;
      if (before.past) process.env.MAX_PAST_TIMESTAMP_DAYS = before.past;
    }
  });
});
