console.log("console.log("");");import { eq, sql } from 'drizzle-orm';
import { db } from '../db/client';
import { webhookEvents, devices, sensorReadings, locationReadings } from '../db/schema';
import {
  tivePayloadSchema,
  validateBusinessRules,
  loadBusinessRuleConfig,
  type TivePayload,
} from './validation/tive';
import { transformSensor, type PaxafeSensorPayload } from './transform/sensor';
import { transformLocation, type PaxafeLocationPayload } from './transform/location';
import { log } from './logger';

export type IngestStatus = 'persisted' | 'duplicate' | 'rejected' | 'failed';

export interface IngestResult {
  status: IngestStatus;
  eventId: string;
  httpStatus: number;
  sensor?: PaxafeSensorPayload;
  location?: PaxafeLocationPayload;
  error?: { code: string; message: string; details?: unknown };
}

/**
 * Idempotency strategy:
 *
 *  1. Caller MAY supply an Idempotency-Key header. If present, we set it on
 *     the webhook_events row with a unique constraint; a retry with the same
 *     key just returns the original outcome.
 *
 *  2. Independently, the sensor/location natural key (device_imei, timestamp,
 *     provider) prevents duplicate normalized rows. We use ON CONFLICT DO
 *     NOTHING and treat conflicts as a "duplicate" success — the caller
 *     doesn't need to retry, the data is already there.
 *
 * Why both? Idempotency-Key catches the case where the same payload retries
 * within the dedup window; the natural key catches the case where the same
 * reading arrives via a different webhook delivery (e.g. the upstream system
 * had two redundant subscribers).
 */
export async function ingestTivePayload(args: {
  rawBody: unknown;
  idempotencyKey: string | null;
  requestId: string;
}): Promise<IngestResult> {
  const { rawBody, idempotencyKey, requestId } = args;
  const t0 = Date.now();

  // 1. Shape validation FIRST — pure in-memory, no DB. We validate before
  //    touching the DB so we can still return useful 422 errors when the DB
  //    is unreachable.
  //
  //    On failure we *also* best-effort persist the rejection to
  //    webhook_events so that operators can see what bad data upstream
  //    systems are sending (query: SELECT * FROM webhook_events WHERE
  //    status = 'rejected'). If the DB insert fails, we still return the
  //    422 — the audit row is a nice-to-have, not a gate.
  const parsed = tivePayloadSchema.safeParse(rawBody);
  if (!parsed.success) {
    const details = parsed.error.flatten();
    const errorInfo = {
      code: 'schema_validation_failed',
      message: 'Payload did not match Tive schema',
      details,
    };

    // Best-effort: persist the rejected payload for forensics.
    let auditEventId = '';
    try {
      // Extract whatever identifiers we can from the raw body, even though
      // it didn't pass validation — helpful for filtering in the events list.
      const raw = rawBody as Record<string, unknown> | null;
      const [event] = await db
        .insert(webhookEvents)
        .values({
          provider: 'Tive',
          rawPayload: (rawBody ?? {}) as object,
          status: 'rejected',
          errorMessage: errorInfo.message,
          errorDetails: { code: errorInfo.code, ...details },
          idempotencyKey: idempotencyKey ?? null,
          deviceId: raw?.DeviceName != null ? String(raw.DeviceName) : null,
          deviceImei: raw?.DeviceId != null ? String(raw.DeviceId) : null,
          processingMs: Date.now() - t0,
        })
        .returning({ id: webhookEvents.id });
      auditEventId = event.id;
    } catch (auditErr) {
      // DB is down — that's fine, the caller still gets a useful 422.
      log.warn('schema_reject_audit_failed', {
        requestId,
        reason: auditErr instanceof Error ? auditErr.message : String(auditErr),
      });
    }

    log.warn('payload_rejected', {
      requestId,
      status: 'schema_validation_failed',
      audited: auditEventId !== '',
      durationMs: Date.now() - t0,
    });

    return {
      status: 'rejected',
      eventId: auditEventId,
      httpStatus: 422,
      error: errorInfo,
    };
  }
  const payload: TivePayload = parsed.data;

  // 2. Idempotency replay check (only if a key was supplied)
  if (idempotencyKey) {
    try {
      const existing = await db
        .select()
        .from(webhookEvents)
        .where(eq(webhookEvents.idempotencyKey, idempotencyKey))
        .limit(1);
      if (existing.length > 0) {
        const evt = existing[0];
        log.info('idempotent_replay', { requestId, route: 'webhook/tive', status: evt.status });
        return {
          status: (evt.status as IngestStatus) === 'persisted' ? 'persisted' : (evt.status as IngestStatus),
          eventId: evt.id,
          httpStatus: 200,
        };
      }
    } catch (err) {
      // DB unreachable during idempotency check — fall through to the audit
      // insert, which will surface the same error with a clearer 503 response.
      log.warn('idempotency_check_failed', { requestId });
    }
  }

  // 3. Persist the raw event up-front. From here on, the DB is required.
  let eventId: string;
  try {
    const [event] = await db
      .insert(webhookEvents)
      .values({
        provider: 'Tive',
        rawPayload: rawBody as object,
        status: 'received',
        idempotencyKey: idempotencyKey ?? null,
        deviceId: payload.DeviceName,
        deviceImei: payload.DeviceId,
      })
      .returning({ id: webhookEvents.id });
    eventId = event.id;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log.error('audit_insert_failed', { requestId, status: 'db_unavailable' });
    return {
      status: 'failed',
      eventId: '',
      httpStatus: 503,
      error: { code: 'database_unavailable', message },
    };
  }

  // 4. Business-rule validation (timestamp window, etc.)
  const ruleConfig = loadBusinessRuleConfig();
  const ruleError = validateBusinessRules(payload, ruleConfig);
  if (ruleError) {
    await markEvent(eventId, 'rejected', ruleError, t0);
    log.warn('payload_rejected', { requestId, status: ruleError.code });
    return {
      status: 'rejected',
      eventId,
      httpStatus: 422,
      error: ruleError,
    };
  }

  // 5. Transform
  const sensor = transformSensor(payload);
  const location = transformLocation(payload);

  // 6. Persist. We use ON CONFLICT DO NOTHING on the natural-key index so that
  //    duplicate readings don't error; we then check if anything was inserted.
  try {
    const sensorInserted = await db
      .insert(sensorReadings)
      .values({
        deviceId: sensor.device_id,
        deviceImei: sensor.device_imei,
        timestamp: sensor.timestamp,
        provider: sensor.provider,
        type: sensor.type,
        temperature: sensor.temperature?.toString() ?? null,
        humidity: sensor.humidity?.toString() ?? null,
        lightLevel: sensor.light_level?.toString() ?? null,
        accelerometer: sensor.accelerometer,
        tilt: sensor.tilt,
        boxOpen: sensor.box_open,
        webhookEventId: eventId,
      })
      .onConflictDoNothing()
      .returning({ id: sensorReadings.id });

    const locationInserted = await db
      .insert(locationReadings)
      .values({
        deviceId: location.device_id,
        deviceImei: location.device_imei,
        timestamp: location.timestamp,
        provider: location.provider,
        type: location.type,
        latitude: location.latitude.toString(),
        longitude: location.longitude.toString(),
        altitude: location.altitude?.toString() ?? null,
        locationAccuracy: location.location_accuracy,
        locationAccuracyCategory: location.location_accuracy_category,
        locationSource: location.location_source,
        address: location.address,
        batteryLevel: location.battery_level,
        cellularDbm: location.cellular_dbm?.toString() ?? null,
        cellularNetworkType: location.cellular_network_type,
        cellularOperator: location.cellular_operator,
        wifiAccessPoints: location.wifi_access_points,
        webhookEventId: eventId,
      })
      .onConflictDoNothing()
      .returning({ id: locationReadings.id });

    // 7. Upsert device directory entry (last_seen tracking).
    await db
      .insert(devices)
      .values({
        deviceImei: payload.DeviceId,
        deviceId: payload.DeviceName,
        provider: 'Tive',
      })
      .onConflictDoUpdate({
        target: [devices.deviceImei, devices.provider],
        set: {
          lastSeenAt: sql`NOW()`,
          deviceId: payload.DeviceName,
        },
      });

    const wasDuplicate = sensorInserted.length === 0 && locationInserted.length === 0;
    const finalStatus: IngestStatus = wasDuplicate ? 'duplicate' : 'persisted';
    await markEvent(eventId, finalStatus, null, t0);

    log.info('payload_processed', {
      requestId,
      deviceImei: payload.DeviceId,
      status: finalStatus,
      durationMs: Date.now() - t0,
    });

    return {
      status: finalStatus,
      eventId,
      httpStatus: 200,
      sensor,
      location,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await markEvent(eventId, 'failed', { code: 'persistence_error', message }, t0);
    log.error('payload_failed', { requestId, status: 'failed', durationMs: Date.now() - t0 });
    return {
      status: 'failed',
      eventId,
      httpStatus: 500,
      error: { code: 'persistence_error', message },
    };
  }
}

async function markEvent(
  id: string,
  status: IngestStatus | 'received',
  error: { code: string; message: string; details?: unknown } | null,
  startedAt: number
) {
  await db
    .update(webhookEvents)
    .set({
      status,
      errorMessage: error?.message ?? null,
      errorDetails: error?.details ?? (error ? { code: error.code } : null),
      processingMs: Date.now() - startedAt,
    })
    .where(eq(webhookEvents.id, id));
}