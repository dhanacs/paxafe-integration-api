import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { authenticate, _resetKeyCache } from '../src/lib/auth';

describe('authenticate', () => {
  const ORIGINAL = process.env.API_KEYS;

  beforeEach(() => {
    _resetKeyCache();
  });

  afterEach(() => {
    if (ORIGINAL === undefined) delete process.env.API_KEYS;
    else process.env.API_KEYS = ORIGINAL;
    _resetKeyCache();
  });

  it('rejects when no keys are configured', () => {
    delete process.env.API_KEYS;
    _resetKeyCache();
    expect(authenticate('anything').ok).toBe(false);
    expect(authenticate('anything').reason).toBe('no_keys_configured');
  });

  it('rejects when no header is presented', () => {
    process.env.API_KEYS = 'secret-key-aaaaaaaaaaaaaaaaaaaaaaa';
    _resetKeyCache();
    expect(authenticate(null).ok).toBe(false);
    expect(authenticate(null).reason).toBe('missing_header');
  });

  it('accepts a valid key', () => {
    process.env.API_KEYS = 'secret-key-aaaaaaaaaaaaaaaaaaaaaaa';
    _resetKeyCache();
    const result = authenticate('secret-key-aaaaaaaaaaaaaaaaaaaaaaa');
    expect(result.ok).toBe(true);
    expect(result.keyIndex).toBe(1);
  });

  it('rejects an invalid key', () => {
    process.env.API_KEYS = 'real-key-aaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    _resetKeyCache();
    const result = authenticate('wrong-key-bbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('invalid_key');
  });

  it('accepts any of multiple configured keys (rotation support)', () => {
    process.env.API_KEYS = 'old-key-aaaaaaaaaaaaaaaaaaa,new-key-bbbbbbbbbbbbbbbbbbb';
    _resetKeyCache();
    expect(authenticate('old-key-aaaaaaaaaaaaaaaaaaa').ok).toBe(true);
    expect(authenticate('new-key-bbbbbbbbbbbbbbbbbbb').ok).toBe(true);
    expect(authenticate('expired-key-cccccccccccccccc').ok).toBe(false);
  });

  it('handles keys of mismatched length safely', () => {
    // Length mismatch should not throw and should not leak length via timing.
    process.env.API_KEYS = 'short-key-aaaaa';
    _resetKeyCache();
    expect(authenticate('a-much-longer-presented-key').ok).toBe(false);
    expect(authenticate('').ok).toBe(false); // empty string treated as missing
  });

  it('ignores whitespace around comma-separated keys', () => {
    process.env.API_KEYS = '  key-1-aaaaaaaaaaaaaaa  ,  key-2-bbbbbbbbbbbbbbb  ';
    _resetKeyCache();
    expect(authenticate('key-1-aaaaaaaaaaaaaaa').ok).toBe(true);
    expect(authenticate('key-2-bbbbbbbbbbbbbbb').ok).toBe(true);
  });
});
