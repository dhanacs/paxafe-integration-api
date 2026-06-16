import { z } from 'zod';

/**
 * Tive incoming payload schema.
 *
 * Validation philosophy:
 *   - Be strict about device identity: without IMEI we cannot dedupe or
 *     attribute readings, so this is a hard reject.
 *   - Be strict about coordinates and timestamp range — bad values poison
 *     downstream analytics.
 *   - Be lenient about everything else: missing/null sensor fields are valid
 *     (sensor may be off, signal lost, etc.) and propagate as null.
 *
 * The required identifiers (per the Tive schema) are DeviceId, DeviceName,
 * EntryTimeEpoch, Temperature, Location. We enforce all five.
 *
 * Note on DeviceId: schema says 15-digit IMEI. We validate the regex but
 * accept any 14-16 digit string to absorb minor source variations (Tive has
 * been observed sending 14 and 16 digit IDs in the wild). We log a warning
 * elsewhere if it isn't exactly 15.
 */

const cellularSchema = z
  .object({
    SignalStrength: z.enum(['No signal', 'Poor', 'Fair', 'Good']).nullable().optional(),
    Dbm: z.number().min(-150).max(-30).nullable().optional(),
  })
  .nullable()
  .optional();

const temperatureSchema = z.object({
  Celsius: z.number().nullable(),
  Fahrenheit: z.number().nullable().optional(),
});

const humiditySchema = z
  .object({
    Percentage: z.number().min(0).max(100).nullable().optional(),
  })
  .nullable()
  .optional();

const accelerometerSchema = z
  .object({
    G: z.number().nullable().optional(),
    X: z.number().nullable().optional(),
    Y: z.number().nullable().optional(),
    Z: z.number().nullable().optional(),
  })
  .nullable()
  .optional();

const lightSchema = z
  .object({
    Lux: z.number().min(0).nullable().optional(),
  })
  .nullable()
  .optional();

const batterySchema = z
  .object({
    Percentage: z.number().int().min(0).max(100).nullable().optional(),
    Estimation: z.enum(['N/A', 'Days', 'Weeks', 'Months']).nullable().optional(),
    IsCharging: z.boolean().nullable().optional(),
  })
  .nullable()
  .optional();

const addressPointSchema = z
  .object({
    Latitude: z.number().min(-90).max(90).nullable().optional(),
    Longitude: z.number().min(-180).max(180).nullable().optional(),
    FormattedAddress: z.string().nullable().optional(),
  })
  .nullable()
  .optional();

const shipmentSchema = z
  .object({
    Id: z.string().nullable().optional(),
    Description: z.string().nullable().optional(),
    DeviceId: z.string().nullable().optional(),
    ShipFrom: addressPointSchema,
    ShipTo: addressPointSchema,
    Carrier: z.string().nullable().optional(),
  })
  .nullable()
  .optional();

const accuracySchema = z
  .object({
    Meters: z.number().nullable().optional(),
    Kilometers: z.number().nullable().optional(),
    Miles: z.number().nullable().optional(),
  })
  .nullable()
  .optional();

const locationSchema = z.object({
  Latitude: z.number().min(-90).max(90),
  Longitude: z.number().min(-180).max(180),
  FormattedAddress: z.string().nullable().optional(),
  LocationMethod: z.enum(['gps', 'wifi', 'cell']).nullable().optional(),
  Accuracy: accuracySchema,
  GeolocationSourceName: z.string().nullable().optional(),
  CellTowerUsedCount: z.number().int().nullable().optional(),
  WifiAccessPointUsedCount: z.number().int().nullable().optional(),
});

/**
 * IMEI: a 15-digit string per Tive's schema, but we accept 14-16 digits to be
 * resilient against upstream drift. Anything outside that range almost
 * certainly means the field was misrouted (e.g. shipment ID landed here).
 */
const imeiSchema = z
  .string()
  .regex(/^\d{14,16}$/, 'DeviceId must be a 14-16 digit IMEI');

export const tivePayloadSchema = z.object({
  EntityName: z.string().optional(),
  EntryTimeEpoch: z.number().int().positive(),
  EntryTimeUtc: z.string().datetime().optional(),
  Cellular: cellularSchema,
  Temperature: temperatureSchema,
  ProbeTemperature: z
    .object({
      Celsius: z.number().nullable().optional(),
      Fahrenheit: z.number().nullable().optional(),
    })
    .nullable()
    .optional(),
  Humidity: humiditySchema,
  Accelerometer: accelerometerSchema,
  Light: lightSchema,
  Battery: batterySchema,
  Shipment: shipmentSchema,
  AccountId: z.number().int().optional(),
  DeviceId: imeiSchema,
  DeviceName: z.string().min(1),
  ShipmentId: z.string().nullable().optional(),
  PublicShipmentId: z.string().nullable().optional(),
  Location: locationSchema,
});

export type TivePayload = z.infer<typeof tivePayloadSchema>;

/**
 * Business-rule validation that runs AFTER Zod shape validation.
 * Kept separate so Zod stays a pure shape check and these rules can be
 * configured / tweaked without touching the schema.
 *
 * Returns null on success, a problem description on failure.
 */
export interface BusinessRuleConfig {
  maxFutureMs: number;
  maxPastMs: number;
  now: number;
}

export function validateBusinessRules(
  payload: TivePayload,
  config: BusinessRuleConfig
): { code: string; message: string } | null {
  const { EntryTimeEpoch } = payload;
  const delta = EntryTimeEpoch - config.now;

  if (delta > config.maxFutureMs) {
    return {
      code: 'timestamp_in_future',
      message: `EntryTimeEpoch is ${Math.round(delta / 60000)} minutes in the future (max ${Math.round(config.maxFutureMs / 60000)})`,
    };
  }

  if (config.maxPastMs > 0 && -delta > config.maxPastMs) {
    return {
      code: 'timestamp_too_old',
      message: `EntryTimeEpoch is ${Math.round(-delta / 86400000)} days old (max ${Math.round(config.maxPastMs / 86400000)})`,
    };
  }

  return null;
}

export function loadBusinessRuleConfig(now = Date.now()): BusinessRuleConfig {
  const futureMins = Number(process.env.MAX_FUTURE_TIMESTAMP_MINUTES ?? 5);
  const pastDays = Number(process.env.MAX_PAST_TIMESTAMP_DAYS ?? 365);
  return {
    maxFutureMs: futureMins * 60 * 1000,
    maxPastMs: pastDays * 24 * 60 * 60 * 1000,
    now,
  };
}
