import type { TivePayload } from '../validation/tive';
import { round, nullable, categorizeAccuracy, normalizeLocationSource } from './helpers';

export interface PaxafeLocationPayload {
  device_id: string;
  device_imei: string;
  timestamp: number;
  provider: 'Tive';
  type: 'Active';
  latitude: number;
  longitude: number;
  altitude: number | null;
  location_accuracy: number | null;
  location_accuracy_category: 'High' | 'Medium' | 'Low' | null;
  location_source: string | null;
  address: {
    street: string | null;
    locality: string | null;
    state: string | null;
    country: string | null;
    postal_code: string | null;
    full_address: string | null;
  } | null;
  battery_level: number | null;
  cellular_dbm: number | null;
  cellular_network_type: string | null;
  cellular_operator: string | null;
  wifi_access_points: number | null;
}

/**
 * Best-effort parser for the FormattedAddress string Tive sends.
 *
 * Tive gives us a single formatted string like:
 *   "114 Hunts Point Market, Bronx, NY 10474, USA"
 *
 * PAXAFE wants structured components. We do not attempt full geocoding here —
 * that would require an external API call and is out of scope for a webhook
 * receiver. Instead we make a reasonable parse for common US/EU formats and
 * always preserve the original in `full_address` so consumers can re-parse if
 * they need more accuracy.
 */
function parseAddress(formatted: string | null | undefined): PaxafeLocationPayload['address'] {
  if (!formatted) return null;

  const parts = formatted.split(',').map((p) => p.trim());

  // Most pessimistic case — only the full string.
  const result: NonNullable<PaxafeLocationPayload['address']> = {
    street: null,
    locality: null,
    state: null,
    country: null,
    postal_code: null,
    full_address: formatted,
  };

  if (parts.length === 1) return result;

  // Heuristic for "Street, City, State PostalCode, Country" (US-style).
  // Last part is often country.
  result.country = parts[parts.length - 1] || null;

  // Second-to-last often "State PostalCode" (US) or just a region.
  const stateZipPart = parts[parts.length - 2];
  if (stateZipPart) {
    const usMatch = stateZipPart.match(/^([A-Z]{2})\s+(\d{4,10})$/);
    if (usMatch) {
      result.state = usMatch[1];
      result.postal_code = usMatch[2];
    } else {
      // Could be a city/region with no postal code, or a postal code only.
      result.state = stateZipPart;
    }
  }

  // Third-to-last: locality (city)
  if (parts.length >= 3) {
    result.locality = parts[parts.length - 3] || null;
  }

  // Anything before that: street (rejoin if multi-comma streets exist)
  if (parts.length >= 4) {
    result.street = parts.slice(0, parts.length - 3).join(', ');
  }

  return result;
}

export function transformLocation(payload: TivePayload): PaxafeLocationPayload {
  const loc = payload.Location;
  const accuracyMeters = loc.Accuracy?.Meters ?? null;

  return {
    device_id: payload.DeviceName,
    device_imei: payload.DeviceId,
    timestamp: payload.EntryTimeEpoch,
    provider: 'Tive',
    type: 'Active',
    latitude: round(loc.Latitude, 6)!,
    longitude: round(loc.Longitude, 6)!,
    altitude: null, // Tive doesn't supply altitude.
    location_accuracy: accuracyMeters != null ? Math.round(accuracyMeters) : null,
    location_accuracy_category: categorizeAccuracy(accuracyMeters),
    location_source: normalizeLocationSource(loc.LocationMethod),
    address: parseAddress(loc.FormattedAddress),
    battery_level: nullable(payload.Battery?.Percentage),
    cellular_dbm: round(nullable(payload.Cellular?.Dbm), 2),
    cellular_network_type: null, // Not provided by Tive.
    cellular_operator: null, // Not provided by Tive.
    wifi_access_points: nullable(loc.WifiAccessPointUsedCount),
  };
}
