# PAXAFE Integration API

Webhook receiver that ingests Tive IoT telemetry, validates it, normalizes it
to the PAXAFE schema, and persists it to PostgreSQL.

**Stack:** Next.js 14 (App Router), TypeScript, Zod, Drizzle ORM, Neon serverless
Postgres driver, Vitest.

---

## Quick start

```bash
# 1. Install deps
npm install

# 2. Set up env
cp .env.example .env
# Edit .env: set DATABASE_URL (Neon/Vercel/Supabase) and API_KEYS

# 3. Create schema (either method works)
psql "$DATABASE_URL" -f src/db/migrations/0000_initial.sql
# or, if you have drizzle-kit:  npm run db:push

# 4. Run tests
npm test

# 5. Run locally
npm run dev
# -> http://localhost:3000
```

## Deploy to Vercel

1. Push this repo to GitHub.
2. In the Vercel dashboard: **New Project** → import the repo.
3. Add a Postgres database (Vercel Storage → Postgres, which provisions Neon),
   or use an external Neon/Supabase. Copy the connection string.
4. Add environment variables:
   - `DATABASE_URL` (pooled connection string)
   - `API_KEYS` (comma-separated; generate with `openssl rand -hex 32`)
5. Deploy. Run the migration SQL against the production DB once.
6. Smoke test:
   ```bash
   curl https://your-app.vercel.app/api/health
   ```

---

## API

### `POST /api/webhook/tive`

Ingest a Tive payload.

**Headers:**
- `x-api-key: <key>` — required.
- `idempotency-key: <opaque>` — optional. If supplied and the same key is replayed, the original outcome is returned without re-processing.
- `content-type: application/json`

**Body:** A Tive payload matching `tive-incoming-schema.json`.

**Response (200, persisted):**
```json
{
  "request_id": "req_xxx",
  "event_id": "uuid",
  "status": "persisted",
  "sensor": { "device_id": "...", "temperature": 10.08, ... },
  "location": { "device_id": "...", "latitude": 40.81, ... }
}
```

**Response statuses:**

| Status | HTTP | Meaning |
|--------|------|---------|
| `persisted` | 200 | Normalized rows written. |
| `duplicate` | 200 | Natural-key collision, data already stored. Idempotent success. |
| `rejected` | 422 | Validation failed. Raw payload archived in `webhook_events` with `status='rejected'`. |
| `failed` | 500 | Unexpected persistence error. Raw payload archived. |

**Error response shape:**
```json
{
  "request_id": "req_xxx",
  "event_id": "uuid",
  "status": "rejected",
  "error": {
    "code": "schema_validation_failed",
    "message": "Payload did not match Tive schema",
    "details": { "fieldErrors": { "DeviceId": ["DeviceId must be a 14-16 digit IMEI"] } }
  }
}
```

### `GET /api/events?limit=25&status=persisted&imei=863257063350583`

List recent webhook events for debugging. Auth required. Returns metadata only
— the raw payload is intentionally not exposed in this endpoint (PII, payload
size). Query the DB directly if you need it.

### `GET /api/health`

No auth. Returns 200 if the process is up and the DB is reachable, 503 otherwise.

---

## Design decisions

### Why synchronous, not queued?

A webhook receiver has two reasonable shapes:
1. **Sync:** validate + transform + persist in the request, return success once it's durable.
2. **Async:** persist raw payload, queue for processing, return 202 immediately.

I chose sync because:
- **Vercel functions max out at 10s on hobby, 60s on pro.** Our hot path takes <200ms (one validate, one transform, three inserts). Plenty of headroom.
- **Tive retries on non-2xx**, so the existing retry mechanism gives us at-least-once delivery for free. Adding a queue means *we* have to handle retries, and the failure modes (dropped messages, DLQ management) are subtle.
- **Sync gives the caller immediate confirmation** that their data is durable. Useful during onboarding when integrators are debugging.

**When I'd switch to async:** if peak ingestion exceeds the function's concurrency limit, if downstream side effects (forwarding to analytics, notifications) start taking >2s, or if we need to support providers that send batches. The `webhook_events` table is already the perfect handoff point — we'd just need to add a worker.

### Why store raw + normalized?

The `webhook_events` table preserves every payload exactly as received. This costs JSONB storage but buys:
- **Replay** when the transform logic changes (and it will — schema evolution is inevitable).
- **Forensics** for "why does the dashboard show 8°C when the customer says they sent 10°C?" — the raw row is the source of truth.
- **Reject visibility** — even invalid payloads are stored, so we can see what bad data upstream systems are sending without needing a separate ingestion log.

### Idempotency: both header and natural key

Two layers, each catching different scenarios:

1. **`Idempotency-Key` header** → uniqueness on `webhook_events.idempotency_key`.
   Handles the case where the upstream system retries the same payload with the same key (e.g. Tive's retry policy on network flakiness).
2. **Natural key `(device_imei, timestamp, provider)`** → uniqueness on normalized tables, `ON CONFLICT DO NOTHING`.
   Handles the case where the same reading arrives via different paths (e.g. two webhook subscribers, or a backfill colliding with live data).

Either layer alone misses cases. Together, replays are safe.

### Validation strategy

Three layers, fail-fast:
1. **JSON parse** (the body parser).
2. **Zod shape validation** (`tivePayloadSchema`).
3. **Business rules** (`validateBusinessRules`) — timestamp window, etc.

Business rules are config-driven (`MAX_FUTURE_TIMESTAMP_MINUTES`, `MAX_PAST_TIMESTAMP_DAYS`) so they can be tightened without a deploy. The future-timestamp rule defends against clock-skewed devices polluting time-series analytics; the past-timestamp rule guards against accidental replay of years-old test data.

**On the "missing device identifiers" invalid samples:** both samples lack `DeviceId` (the 15-digit IMEI). I treat IMEI as non-negotiable because:
- It's the only globally unique hardware identifier.
- Without it we can't dedupe reliably (the natural key depends on it).
- `DeviceName` is user-customizable, so two devices can share it.

Sample B sets `DeviceName: "Ship33CABOL"` — almost certainly a shipment ID landing in the wrong field. Better to reject loudly than silently store garbage.

### Device identifier mapping

| PAXAFE field | Source | Why |
|--------------|--------|-----|
| `device_id` | `DeviceName` | PAXAFE schema literally says "Device identifier (from DeviceName)". |
| `device_imei` | `DeviceId` | Tive's `DeviceId` is the 15-digit IMEI. Hardware-stable. |

### Numeric precision

PAXAFE schema specifies decimal places per field:
- Temperature: 2dp
- Humidity: 1dp
- Accelerometer XYZ + magnitude: 3dp
- Lat/Lon: 6dp (≈11cm accuracy, standard for IoT)
- Cellular dBm: 2dp

Rounding is applied in the transform layer so the output payload is spec-compliant. The DB uses matching `NUMERIC(p,s)` types so precision survives a round trip. **Avoid `FLOAT`/`DOUBLE PRECISION` for any of these** — small precision losses accumulate across aggregations.

### Location accuracy categorization

PAXAFE specifies enum `High | Medium | Low | null` but doesn't define thresholds. I chose:
- **High:** ≤50m (typical GPS lock or strong WiFi)
- **Medium:** ≤500m (degraded GPS / multi-AP WiFi)
- **Low:** >500m (cell tower triangulation)

These align with the boundaries between location method capabilities — a GPS reading should always come out High, a cell-only reading should always come out Low. Adjustable in `src/lib/transform/helpers.ts:categorizeAccuracy`.

### Address parsing

Tive sends `FormattedAddress` as a single string. PAXAFE wants structured components. I do best-effort comma splitting tuned for US-style addresses (last-segment country, "STATE ZIP" detection). The original string is always preserved in `full_address` so downstream consumers can re-parse with a better tool (or call a geocoding API) if they need more accuracy.

This is the right tradeoff for a webhook receiver — full reverse-geocoding would need an external API, costs money, and adds latency. Punt to the consumer.

### Auth

- API key in `x-api-key` header.
- Multi-key support via comma-separated env var. Enables zero-downtime rotation: add new key, distribute to clients, remove old key.
- `crypto.timingSafeEqual` for constant-time compare. Length-mismatched keys do a same-length zero-compare so timing doesn't leak the configured key's length.
- Log only `keyIndex` (1-based position), never the key itself.

For higher-stakes deployments, switch to mTLS or HMAC-signed payloads (Tive supports HMAC).

### Database schema

Four tables, all indexed for the actual query patterns:

```
webhook_events   <─ raw payload + audit + idempotency
   │
   ├──> sensor_readings   <─ PAXAFE sensor normalized
   └──> location_readings <─ PAXAFE location normalized

devices  <─ directory, last-seen tracking
```

Why not partition by time? At realistic IoT volumes (millions of rows/year per
customer), Postgres handles this fine with the device+timestamp index. I'd
revisit partitioning at ~100M rows or when retention policies require it.

Why JSONB for accelerometer/address/error_details? Schema-flexibility for
shapes that don't drive queries. The B-tree indexes only cover columns we
actually filter or order by.

---

## Scalability notes

| Concern | Current | When to revisit |
|---------|---------|-----------------|
| Throughput | ~50 req/s per Vercel function instance | Add queue at >500 req/s sustained |
| DB connections | Neon HTTP driver (no pooling needed) | Switch to connection pooling for raw SQL workloads |
| Multi-provider | Hard-coded `provider='Tive'` | Generalize transform layer; add provider dispatch in the route |
| Rate limiting | None — relies on Vercel's built-in DDoS protection | Add per-API-key rate limiting (Upstash Redis works on Vercel) |
| PII | No PII stored in normalized tables; raw payloads may contain addresses | Add retention policy on `webhook_events` (e.g. 90-day TTL via partitioning or scheduled delete) |
| Observability | Structured JSON logs to stdout (Vercel logs) | Pipe to a log aggregator (Datadog, Axiom) and emit metrics |

---

## Project layout

```
src/
  app/
    api/
      webhook/tive/route.ts   # the main endpoint
      events/route.ts         # GET recent events (debug)
      health/route.ts         # liveness + DB check
    page.tsx                  # landing/status page
  db/
    schema.ts                 # Drizzle table defs
    client.ts                 # Neon HTTP client wrapper
    migrations/0000_initial.sql
  lib/
    auth.ts                   # API key auth
    logger.ts                 # structured JSON logger
    ingest.ts                 # orchestrator: validate → transform → persist
    validation/tive.ts        # Zod + business rules
    transform/
      sensor.ts               # Tive → PAXAFE sensor
      location.ts             # Tive → PAXAFE location
      helpers.ts              # shared (rounding, accuracy categorization)
tests/
  transform.test.ts
  validation.test.ts
  auth.test.ts
```

---

## Assumptions made

1. **IMEI is required** even though the original Tive schema only marks `DeviceId, DeviceName, EntryTimeEpoch, Temperature, Location` as required. The schema *describes* `DeviceId` as a 15-digit IMEI, so a missing/malformed one is a real data quality problem worth rejecting.
2. **Tive devices are always `type: "Active"`** (real-time trackers). The PAXAFE schema's example shows this; Tive doesn't ship passive loggers.
3. **Timestamps are epoch ms.** Tive's schema confirms this. I do not currently support `EntryTimeUtc` as a fallback; it would be a one-line addition if observed in production.
4. **No geocoding.** Best-effort string parsing only; `full_address` preserves the original.
5. **Single tenant for the API key.** Multiple keys are supported for rotation, not multi-tenancy. For multi-tenant, add a `tenant_id` column and bind keys to tenants.
