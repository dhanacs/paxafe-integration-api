export default function HomePage() {
  return (
    <main className="container">
      <h1>PAXAFE Integration API</h1>
      <p className="muted">
        Webhook receiver for Tive IoT telemetry. Validates incoming payloads,
        transforms them to the PAXAFE normalized format, and persists to
        PostgreSQL.
      </p>

      <h2>Endpoints</h2>
      <div className="card">
        <p>
          <code>POST /api/webhook/tive</code> &mdash; ingest a Tive payload.
          Requires <code>x-api-key</code> header. Optional{' '}
          <code>idempotency-key</code> header for safe retries.
        </p>
        <p>
          <code>GET /api/events</code> &mdash; list recent webhook events.
          Supports <code>?limit</code>, <code>?status</code>, <code>?imei</code>.
        </p>
        <p>
          <code>GET /api/health</code> &mdash; health check including DB
          reachability. No auth required.
        </p>
      </div>

      <h2>Example</h2>
      <pre>{`curl -X POST https://your-app.vercel.app/api/webhook/tive \\
  -H "Content-Type: application/json" \\
  -H "x-api-key: $API_KEY" \\
  -d '{
    "DeviceId": "863257063350583",
    "DeviceName": "A571992",
    "EntryTimeEpoch": 1739215646000,
    "Temperature": { "Celsius": 10.08 },
    "Location": { "Latitude": 40.81, "Longitude": -73.88 }
  }'`}</pre>

      <h2>Response statuses</h2>
      <div className="card">
        <p>
          <span className="badge success">persisted</span> &mdash; normalized rows written.
        </p>
        <p>
          <span className="badge">duplicate</span> &mdash; natural-key collision, already stored.
        </p>
        <p>
          <span className="badge danger">rejected</span> &mdash; validation failed, no rows written
          (raw payload still archived).
        </p>
        <p>
          <span className="badge danger">failed</span> &mdash; unexpected persistence error.
        </p>
      </div>

      <p className="muted" style={{ marginTop: 48, fontSize: 13 }}>
        See the README on GitHub for setup, schema, and design decisions.
      </p>
    </main>
  );
}
