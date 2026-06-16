/**
 * Shared helpers for Tive → PAXAFE transforms.
 *
 * Decimal-place handling: PAXAFE schema specifies precision per field
 * (temperature 2dp, humidity 1dp, etc). We do the rounding here in the
 * transform layer rather than relying on the DB's NUMERIC type, because:
 *   1. The output payload (e.g. if this is ever forwarded to another system)
 *      needs to match spec, not just the DB representation.
 *   2. Consumers reading the API see consistent numbers.
 */

export function round(value: number | null | undefined, decimals: number): number | null {
  if (value === null || value === undefined || Number.isNaN(value)) return null;
  const factor = Math.pow(10, decimals);
  // Half-away-from-zero (commercial rounding) — JS's Math.round rounds half
  // toward +Infinity, which produces -0.562 from -0.5625 instead of the
  // expected -0.563 (per the PAXAFE schema's own example).
  const sign = value < 0 ? -1 : 1;
  return (sign * Math.round(Math.abs(value) * factor)) / factor;
}

export function nullable<T>(value: T | undefined | null): T | null {
  return value === undefined || value === null ? null : value;
}

/**
 * Tive's Cellular.SignalStrength categories → PAXAFE's location_accuracy_category
 * are unrelated; the latter describes GPS/WiFi/Cell location *accuracy*, not
 * signal strength. We map purely from accuracy meters.
 *
 * Buckets chosen to align with common GPS/WiFi/Cell accuracy ranges:
 *   - High:   ≤ 50m   (GPS lock or strong WiFi)
 *   - Medium: ≤ 500m  (degraded GPS / multi-AP WiFi)
 *   - Low:    > 500m  (cell tower triangulation)
 */
export function categorizeAccuracy(meters: number | null | undefined): 'High' | 'Medium' | 'Low' | null {
  if (meters === null || meters === undefined) return null;
  if (meters <= 50) return 'High';
  if (meters <= 500) return 'Medium';
  return 'Low';
}

/**
 * Tive uses lowercase 'gps'/'wifi'/'cell'. PAXAFE schema's example uses
 * capitalized 'WiFi'. We normalize to PAXAFE-friendly forms.
 */
export function normalizeLocationSource(method: string | null | undefined): string | null {
  if (!method) return null;
  switch (method.toLowerCase()) {
    case 'gps':
      return 'GPS';
    case 'wifi':
      return 'WiFi';
    case 'cell':
      return 'Cellular';
    default:
      return method;
  }
}
