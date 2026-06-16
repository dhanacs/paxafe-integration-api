import { timingSafeEqual } from 'node:crypto';

/**
 * API-key auth with these properties:
 *  - Multiple valid keys at once (env var is comma-separated) → enables rotation
 *    without downtime.
 *  - Constant-time comparison via timingSafeEqual to defeat timing attacks.
 *  - Keys returned by reference (label/index) for logging without leaking the
 *    secret itself.
 */

let cachedKeys: Buffer[] | null = null;

function loadKeys(): Buffer[] {
  if (cachedKeys) return cachedKeys;
  const raw = process.env.API_KEYS || '';
  cachedKeys = raw
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean)
    .map((k) => Buffer.from(k, 'utf8'));
  return cachedKeys;
}

/**
 * For tests — flush the in-memory cache so changes to process.env are picked up.
 */
export function _resetKeyCache() {
  cachedKeys = null;
}

export interface AuthResult {
  ok: boolean;
  keyIndex?: number; // 1-based index for logging, never the key itself.
  reason?: 'missing_header' | 'invalid_key' | 'no_keys_configured';
}

export function authenticate(presented: string | null | undefined): AuthResult {
  const keys = loadKeys();
  if (keys.length === 0) {
    return { ok: false, reason: 'no_keys_configured' };
  }
  if (!presented) {
    return { ok: false, reason: 'missing_header' };
  }

  const presentedBuf = Buffer.from(presented, 'utf8');
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    // timingSafeEqual requires equal-length buffers, so length-mismatched keys
    // are rejected after a constant-time compare against a same-length zero
    // buffer to avoid leaking length information.
    if (k.length !== presentedBuf.length) {
      timingSafeEqual(Buffer.alloc(k.length), Buffer.alloc(k.length));
      continue;
    }
    if (timingSafeEqual(k, presentedBuf)) {
      return { ok: true, keyIndex: i + 1 };
    }
  }
  return { ok: false, reason: 'invalid_key' };
}
