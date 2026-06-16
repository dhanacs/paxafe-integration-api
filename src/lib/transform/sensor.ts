import type { TivePayload } from '../validation/tive';
import { round, nullable } from './helpers';

/**
 * Output type matching the PAXAFE sensor schema exactly.
 * Kept as a TS interface (rather than reusing Drizzle's inferred insert type)
 * because this is the spec-compliant external shape — DB columns may diverge
 * later (e.g. extra audit fields) without changing what we emit.
 */
export interface PaxafeSensorPayload {
  device_id: string;
  device_imei: string;
  timestamp: number;
  provider: 'Tive';
  type: 'Active';
  temperature: number | null;
  humidity: number | null;
  light_level: number | null;
  accelerometer: {
    x: number | null;
    y: number | null;
    z: number | null;
    magnitude: number | null;
  } | null;
  tilt: null; // Not available from Tive per the schema notes.
  box_open: boolean | null; // Not available from Tive currently.
}

export function transformSensor(payload: TivePayload): PaxafeSensorPayload {
  // device_id from DeviceName (per PAXAFE schema: "Device identifier (from DeviceName)")
  // device_imei from DeviceId (Tive's 15-digit hardware ID)
  const accel = payload.Accelerometer;
  const hasAccel = accel && (accel.X != null || accel.Y != null || accel.Z != null || accel.G != null);

  return {
    device_id: payload.DeviceName,
    device_imei: payload.DeviceId,
    timestamp: payload.EntryTimeEpoch,
    provider: 'Tive',
    type: 'Active', // Tive trackers are real-time → Active
    temperature: round(payload.Temperature.Celsius, 2),
    humidity: round(nullable(payload.Humidity?.Percentage), 1),
    light_level: round(nullable(payload.Light?.Lux), 1),
    accelerometer: hasAccel
      ? {
          x: round(nullable(accel.X), 3),
          y: round(nullable(accel.Y), 3),
          z: round(nullable(accel.Z), 3),
          magnitude: round(nullable(accel.G), 3),
        }
      : null,
    tilt: null,
    box_open: null,
  };
}
