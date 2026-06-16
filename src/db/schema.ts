import {
  pgTable,
  uuid,
  text,
  timestamp,
  jsonb,
  bigint,
  bigserial,
  integer,
  numeric,
  boolean,
  uniqueIndex,
  index,
} from 'drizzle-orm/pg-core';

/**
 * webhook_events
 * -----------------------------------------------------------------------------
 * Append-only log of every incoming webhook, raw payload and all.
 * Acts as the audit trail and the replay source: if downstream transforms are
 * ever updated or a bug is found, we can re-process from this table without
 * needing the upstream provider to resend.
 *
 * `status` tracks where in the pipeline the event ended up:
 *   'received'   -> stored, validation not yet attempted (shouldn't persist long)
 *   'rejected'   -> validation failed, no normalized rows produced
 *   'persisted'  -> normalized rows written to sensor_readings/location_readings
 *   'duplicate'  -> natural key collision; treated as a successful no-op
 *   'failed'     -> unexpected error during processing (look at error_message)
 */
export const webhookEvents = pgTable(
  'webhook_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
    provider: text('provider').notNull(),
    rawPayload: jsonb('raw_payload').notNull(),
    status: text('status').notNull(),
    errorMessage: text('error_message'),
    errorDetails: jsonb('error_details'),
    // Client-supplied or server-derived; allows callers to replay safely.
    idempotencyKey: text('idempotency_key'),
    // Free-form identifiers extracted from payload for quick filtering.
    deviceImei: text('device_imei'),
    deviceId: text('device_id'),
    processingMs: integer('processing_ms'),
  },
  (t) => ({
    receivedIdx: index('idx_webhook_received').on(t.receivedAt),
    statusIdx: index('idx_webhook_status').on(t.status),
    imeiIdx: index('idx_webhook_imei').on(t.deviceImei),
    idemUq: uniqueIndex('uq_webhook_idempotency').on(t.idempotencyKey),
  })
);

/**
 * devices
 * -----------------------------------------------------------------------------
 * Lightweight directory of every device we've ever heard from. Lets us answer
 * "when did we last see device X?" without scanning sensor_readings, and is the
 * natural place to attach metadata (customer, asset tags, alert rules) later.
 *
 * Keyed on (device_imei, provider) — IMEI is globally unique to hardware, but
 * scoping by provider lets the same physical device be onboarded with multiple
 * providers without collision (unusual but it happens).
 */
export const devices = pgTable(
  'devices',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    deviceImei: text('device_imei').notNull(),
    deviceId: text('device_id').notNull(),
    provider: text('provider').notNull(),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    imeiProviderUq: uniqueIndex('uq_devices_imei_provider').on(t.deviceImei, t.provider),
  })
);

/**
 * sensor_readings
 * -----------------------------------------------------------------------------
 * PAXAFE-normalized sensor data. One row per (device, timestamp) — duplicates
 * from retried webhooks are silently rejected via the unique index, which is
 * the cheapest possible deduplication.
 *
 * Numeric precision matches the PAXAFE schema (e.g. temperature 2dp, humidity 1dp).
 * Accelerometer + tilt are stored as JSONB rather than expanded into columns
 * because we don't query their internals and the shape may grow.
 */
export const sensorReadings = pgTable(
  'sensor_readings',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    deviceId: text('device_id').notNull(),
    deviceImei: text('device_imei').notNull(),
    // Epoch ms; bigint because JS numbers are fine but the column should be 64-bit.
    timestamp: bigint('timestamp', { mode: 'number' }).notNull(),
    provider: text('provider').notNull(),
    type: text('type').notNull(),
    temperature: numeric('temperature', { precision: 6, scale: 2 }),
    humidity: numeric('humidity', { precision: 4, scale: 1 }),
    lightLevel: numeric('light_level', { precision: 10, scale: 1 }),
    accelerometer: jsonb('accelerometer'),
    tilt: jsonb('tilt'),
    boxOpen: boolean('box_open'),
    webhookEventId: uuid('webhook_event_id').references(() => webhookEvents.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    naturalKeyUq: uniqueIndex('uq_sensor_natural_key').on(t.deviceImei, t.timestamp, t.provider),
    deviceTimeIdx: index('idx_sensor_device_time').on(t.deviceImei, t.timestamp),
  })
);

/**
 * location_readings
 * -----------------------------------------------------------------------------
 * PAXAFE-normalized location data. Same shape rules as sensor_readings:
 * natural-key dedup, JSONB for the nested address object.
 *
 * Lat/Lon stored as NUMERIC(9,6) — ~11cm precision at the equator, plenty for
 * IoT trackers. Don't use FLOAT here; it complicates exact-match queries and
 * precision drifts under aggregation.
 */
export const locationReadings = pgTable(
  'location_readings',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    deviceId: text('device_id').notNull(),
    deviceImei: text('device_imei').notNull(),
    timestamp: bigint('timestamp', { mode: 'number' }).notNull(),
    provider: text('provider').notNull(),
    type: text('type').notNull(),
    latitude: numeric('latitude', { precision: 9, scale: 6 }).notNull(),
    longitude: numeric('longitude', { precision: 9, scale: 6 }).notNull(),
    altitude: numeric('altitude', { precision: 8, scale: 2 }),
    locationAccuracy: integer('location_accuracy'),
    locationAccuracyCategory: text('location_accuracy_category'),
    locationSource: text('location_source'),
    address: jsonb('address'),
    batteryLevel: integer('battery_level'),
    cellularDbm: numeric('cellular_dbm', { precision: 6, scale: 2 }),
    cellularNetworkType: text('cellular_network_type'),
    cellularOperator: text('cellular_operator'),
    wifiAccessPoints: integer('wifi_access_points'),
    webhookEventId: uuid('webhook_event_id').references(() => webhookEvents.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    naturalKeyUq: uniqueIndex('uq_location_natural_key').on(t.deviceImei, t.timestamp, t.provider),
    deviceTimeIdx: index('idx_location_device_time').on(t.deviceImei, t.timestamp),
  })
);

export type WebhookEvent = typeof webhookEvents.$inferSelect;
export type NewWebhookEvent = typeof webhookEvents.$inferInsert;
export type SensorReading = typeof sensorReadings.$inferSelect;
export type NewSensorReading = typeof sensorReadings.$inferInsert;
export type LocationReading = typeof locationReadings.$inferSelect;
export type NewLocationReading = typeof locationReadings.$inferInsert;
