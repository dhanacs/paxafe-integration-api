import { describe, it, expect } from 'vitest';
import { transformSensor } from '../src/lib/transform/sensor';
import { transformLocation } from '../src/lib/transform/location';
import { tivePayloadSchema } from '../src/lib/validation/tive';

/**
 * Helper: parse a raw object through the Zod schema before transforming.
 * Mirrors the production pipeline so we catch schema/transform mismatches.
 */
function parse(raw: unknown) {
  const result = tivePayloadSchema.safeParse(raw);
  if (!result.success) {
    throw new Error('Test fixture failed schema validation: ' + JSON.stringify(result.error.format()));
  }
  return result.data;
}

describe('transformSensor', () => {
  it('handles the standard temperature shipment sample', () => {
    const payload = parse({
      EntityName: 'A571992',
      EntryTimeEpoch: 1739215646000,
      Temperature: { Celsius: 10.078125, Fahrenheit: 50.140625 },
      Humidity: { Percentage: 38.70000076293945 },
      Accelerometer: { G: 0.9901862198596787, X: -0.5625, Y: -0.4375, Z: 0.6875 },
      Light: { Lux: 0 },
      DeviceId: '863257063350583',
      DeviceName: 'A571992',
      Location: { Latitude: 40.810562, Longitude: -73.879285 },
    });

    const result = transformSensor(payload);

    expect(result.device_id).toBe('A571992');
    expect(result.device_imei).toBe('863257063350583');
    expect(result.timestamp).toBe(1739215646000);
    expect(result.provider).toBe('Tive');
    expect(result.type).toBe('Active');
    expect(result.temperature).toBe(10.08); // 2 decimal places
    expect(result.humidity).toBe(38.7); // 1 decimal
    expect(result.light_level).toBe(0);
    expect(result.accelerometer).toEqual({
      x: -0.563,
      y: -0.438,
      z: 0.688,
      magnitude: 0.99,
    });
    expect(result.tilt).toBeNull();
    expect(result.box_open).toBeNull();
  });

  it('handles minimal payload (only required fields)', () => {
    const payload = parse({
      EntityName: 'D456789',
      EntryTimeEpoch: 1739474846000,
      DeviceId: '866088073468442',
      DeviceName: 'D456789',
      Temperature: { Celsius: 22.0 },
      Location: { Latitude: 35.6762, Longitude: 139.6503 },
    });

    const result = transformSensor(payload);

    expect(result.temperature).toBe(22.0);
    expect(result.humidity).toBeNull();
    expect(result.light_level).toBeNull();
    expect(result.accelerometer).toBeNull();
  });

  it('handles null temperature (sensor failure)', () => {
    const payload = parse({
      EntryTimeEpoch: 1739215646000,
      DeviceId: '863257063350583',
      DeviceName: 'A571992',
      Temperature: { Celsius: null },
      Location: { Latitude: 40.0, Longitude: -73.0 },
    });

    expect(transformSensor(payload).temperature).toBeNull();
  });

  it('rounds humidity to 1 decimal place per PAXAFE spec', () => {
    const payload = parse({
      EntryTimeEpoch: 1739215646000,
      DeviceId: '863257063350583',
      DeviceName: 'A571992',
      Temperature: { Celsius: 10 },
      Humidity: { Percentage: 55.789 },
      Location: { Latitude: 40, Longitude: -73 },
    });
    expect(transformSensor(payload).humidity).toBe(55.8);
  });

  it('rounds accelerometer axes to 3 decimal places', () => {
    const payload = parse({
      EntryTimeEpoch: 1739215646000,
      DeviceId: '863257063350583',
      DeviceName: 'A571992',
      Temperature: { Celsius: 10 },
      Accelerometer: { G: 1.0001234, X: 0.12345678, Y: -0.98765, Z: 0.55555 },
      Location: { Latitude: 40, Longitude: -73 },
    });
    const accel = transformSensor(payload).accelerometer!;
    expect(accel.x).toBe(0.123);
    expect(accel.y).toBe(-0.988);
    expect(accel.z).toBe(0.556);
    expect(accel.magnitude).toBe(1);
  });
});

describe('transformLocation', () => {
  it('maps WiFi-based location with full address', () => {
    const payload = parse({
      EntityName: 'A571992',
      EntryTimeEpoch: 1739215646000,
      Cellular: { SignalStrength: 'Poor', Dbm: -100 },
      Battery: { Percentage: 65, Estimation: 'N/A', IsCharging: false },
      DeviceId: '863257063350583',
      DeviceName: 'A571992',
      Temperature: { Celsius: 10 },
      Location: {
        Latitude: 40.810562,
        Longitude: -73.879285,
        FormattedAddress: '114 Hunts Point Market, Bronx, NY 10474, USA',
        LocationMethod: 'wifi',
        Accuracy: { Meters: 23 },
        WifiAccessPointUsedCount: 5,
      },
    });

    const result = transformLocation(payload);

    expect(result.latitude).toBe(40.810562);
    expect(result.longitude).toBe(-73.879285);
    expect(result.location_source).toBe('WiFi');
    expect(result.location_accuracy).toBe(23);
    expect(result.location_accuracy_category).toBe('High');
    expect(result.battery_level).toBe(65);
    expect(result.cellular_dbm).toBe(-100);
    expect(result.wifi_access_points).toBe(5);

    expect(result.address).toEqual({
      street: '114 Hunts Point Market',
      locality: 'Bronx',
      state: 'NY',
      postal_code: '10474',
      country: 'USA',
      full_address: '114 Hunts Point Market, Bronx, NY 10474, USA',
    });
  });

  it('categorizes GPS-tier accuracy as High', () => {
    const payload = parse({
      EntryTimeEpoch: 1739215646000,
      DeviceId: '866088073468440',
      DeviceName: 'B234567',
      Temperature: { Celsius: 4.5 },
      Location: {
        Latitude: 37.7749,
        Longitude: -122.4194,
        LocationMethod: 'gps',
        Accuracy: { Meters: 5 },
      },
    });

    const result = transformLocation(payload);
    expect(result.location_source).toBe('GPS');
    expect(result.location_accuracy_category).toBe('High');
  });

  it('categorizes cell-tower accuracy as Low', () => {
    const payload = parse({
      EntryTimeEpoch: 1739215646000,
      DeviceId: '866088073468441',
      DeviceName: 'C345678',
      Temperature: { Celsius: -18.5 },
      Location: {
        Latitude: 51.5074,
        Longitude: -0.1278,
        LocationMethod: 'cell',
        Accuracy: { Meters: 500 },
      },
    });
    const result = transformLocation(payload);
    expect(result.location_source).toBe('Cellular');
    expect(result.location_accuracy_category).toBe('Medium'); // 500 is exactly the boundary

    // 501 should tip into Low
    const payload2 = parse({
      EntryTimeEpoch: 1739215646000,
      DeviceId: '866088073468441',
      DeviceName: 'C345678',
      Temperature: { Celsius: -18.5 },
      Location: {
        Latitude: 51.5074,
        Longitude: -0.1278,
        LocationMethod: 'cell',
        Accuracy: { Meters: 501 },
      },
    });
    expect(transformLocation(payload2).location_accuracy_category).toBe('Low');
  });

  it('handles minimal location with no accuracy or address', () => {
    const payload = parse({
      EntryTimeEpoch: 1739474846000,
      DeviceId: '866088073468442',
      DeviceName: 'D456789',
      Temperature: { Celsius: 22.0 },
      Location: { Latitude: 35.6762, Longitude: 139.6503 },
    });
    const result = transformLocation(payload);
    expect(result.location_accuracy).toBeNull();
    expect(result.location_accuracy_category).toBeNull();
    expect(result.location_source).toBeNull();
    expect(result.address).toBeNull();
  });

  it('parses single-segment formatted address (e.g. just a city name)', () => {
    const payload = parse({
      EntryTimeEpoch: 1739215646000,
      DeviceId: '866088073468441',
      DeviceName: 'C345678',
      Temperature: { Celsius: 22 },
      Location: {
        Latitude: 51.5,
        Longitude: -0.1,
        FormattedAddress: 'London, UK',
      },
    });
    const addr = transformLocation(payload).address!;
    expect(addr.country).toBe('UK');
    expect(addr.state).toBe('London');
    expect(addr.full_address).toBe('London, UK');
  });

  it('preserves coordinate precision to 6 decimals', () => {
    const payload = parse({
      EntryTimeEpoch: 1739215646000,
      DeviceId: '863257063350583',
      DeviceName: 'A571992',
      Temperature: { Celsius: 10 },
      Location: { Latitude: 40.8105621234, Longitude: -73.8792851234 },
    });
    const result = transformLocation(payload);
    expect(result.latitude).toBe(40.810562);
    expect(result.longitude).toBe(-73.879285);
  });
});
