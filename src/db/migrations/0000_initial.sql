-- PAXAFE Integration API - initial schema
-- Run this against your PostgreSQL instance before deploying.
-- Equivalent to `pnpm db:push` but doesn't require Drizzle CLI.

-- ---------------------------------------------------------------------------
-- webhook_events: audit log + replay source for every incoming payload
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS webhook_events (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  received_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  provider        TEXT NOT NULL,
  raw_payload     JSONB NOT NULL,
  status          TEXT NOT NULL,
  error_message   TEXT,
  error_details   JSONB,
  idempotency_key TEXT,
  device_imei     TEXT,
  device_id       TEXT,
  processing_ms   INTEGER
);

CREATE INDEX IF NOT EXISTS idx_webhook_received ON webhook_events (received_at DESC);
CREATE INDEX IF NOT EXISTS idx_webhook_status   ON webhook_events (status);
CREATE INDEX IF NOT EXISTS idx_webhook_imei     ON webhook_events (device_imei);
CREATE UNIQUE INDEX IF NOT EXISTS uq_webhook_idempotency ON webhook_events (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- ---------------------------------------------------------------------------
-- devices: directory of all known devices, last-seen tracking
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS devices (
  id             BIGSERIAL PRIMARY KEY,
  device_imei    TEXT NOT NULL,
  device_id      TEXT NOT NULL,
  provider       TEXT NOT NULL,
  first_seen_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_devices_imei_provider ON devices (device_imei, provider);

-- ---------------------------------------------------------------------------
-- sensor_readings: PAXAFE-normalized sensor data
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS sensor_readings (
  id                BIGSERIAL PRIMARY KEY,
  device_id         TEXT NOT NULL,
  device_imei       TEXT NOT NULL,
  timestamp         BIGINT NOT NULL,
  provider          TEXT NOT NULL,
  type              TEXT NOT NULL,
  temperature       NUMERIC(6,2),
  humidity          NUMERIC(4,1),
  light_level       NUMERIC(10,1),
  accelerometer     JSONB,
  tilt              JSONB,
  box_open          BOOLEAN,
  webhook_event_id  UUID REFERENCES webhook_events(id),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_sensor_natural_key
  ON sensor_readings (device_imei, timestamp, provider);
CREATE INDEX IF NOT EXISTS idx_sensor_device_time
  ON sensor_readings (device_imei, timestamp DESC);

-- ---------------------------------------------------------------------------
-- location_readings: PAXAFE-normalized location data
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS location_readings (
  id                          BIGSERIAL PRIMARY KEY,
  device_id                   TEXT NOT NULL,
  device_imei                 TEXT NOT NULL,
  timestamp                   BIGINT NOT NULL,
  provider                    TEXT NOT NULL,
  type                        TEXT NOT NULL,
  latitude                    NUMERIC(9,6) NOT NULL,
  longitude                   NUMERIC(9,6) NOT NULL,
  altitude                    NUMERIC(8,2),
  location_accuracy           INTEGER,
  location_accuracy_category  TEXT,
  location_source             TEXT,
  address                     JSONB,
  battery_level               INTEGER,
  cellular_dbm                NUMERIC(6,2),
  cellular_network_type       TEXT,
  cellular_operator           TEXT,
  wifi_access_points          INTEGER,
  webhook_event_id            UUID REFERENCES webhook_events(id),
  created_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_location_natural_key
  ON location_readings (device_imei, timestamp, provider);
CREATE INDEX IF NOT EXISTS idx_location_device_time
  ON location_readings (device_imei, timestamp DESC);
