import { NextRequest, NextResponse } from 'next/server';
import { authenticate } from '@/lib/auth';
import { ingestTivePayload } from '@/lib/ingest';
import { log, newRequestId } from '@/lib/logger';

// Force Node runtime — neon-http works on edge too but we want consistent
// behavior with crypto.timingSafeEqual and JSON handling.
export const runtime = 'nodejs';
// No caching for webhook endpoints.
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const requestId = newRequestId();
  const route = 'POST /api/webhook/tive';

  // --- Auth -----------------------------------------------------------------
  const apiKey = req.headers.get('x-api-key');
  const auth = authenticate(apiKey);
  if (!auth.ok) {
    log.warn('auth_failed', { requestId, route, status: auth.reason });
    // Don't reveal whether the key was missing vs invalid to non-authenticated callers.
    return NextResponse.json(
      {
        request_id: requestId,
        error: { code: 'unauthorized', message: 'Invalid or missing API key' },
      },
      {
        status: 401,
        headers: { 'x-request-id': requestId, 'www-authenticate': 'ApiKey' },
      }
    );
  }

  // --- Parse body -----------------------------------------------------------
  let body: unknown;
  try {
    body = await req.json();
  } catch (_err) {
    log.warn('body_parse_failed', { requestId, route });
    return NextResponse.json(
      {
        request_id: requestId,
        error: { code: 'invalid_json', message: 'Request body is not valid JSON' },
      },
      { status: 400, headers: { 'x-request-id': requestId } }
    );
  }

  // --- Idempotency key (optional) -------------------------------------------
  const idempotencyKey = req.headers.get('idempotency-key');

  // --- Process --------------------------------------------------------------
  try {
    const result = await ingestTivePayload({
      rawBody: body,
      idempotencyKey,
      requestId,
    });

    const responseBody: Record<string, unknown> = {
      request_id: requestId,
      event_id: result.eventId,
      status: result.status,
    };

    if (result.error) {
      responseBody.error = result.error;
    }

    // Include the normalized output on success — handy for callers that want
    // to confirm the transform without re-querying.
    if (result.sensor) responseBody.sensor = result.sensor;
    if (result.location) responseBody.location = result.location;

    return NextResponse.json(responseBody, {
      status: result.httpStatus,
      headers: { 'x-request-id': requestId },
    });
  } catch (err) {
    // Anything that escapes ingestTivePayload is genuinely unexpected; the
    // ingest layer catches its own persistence errors.
    const message = err instanceof Error ? err.message : String(err);
    log.error('unhandled_error', { requestId, route, status: 'failed' });
    return NextResponse.json(
      {
        request_id: requestId,
        error: { code: 'internal_error', message: 'Unexpected server error' },
        // Don't leak `message` in prod. Including here as the exercise emphasizes
        // production thinking — replace with a feature flag for verbose errors.
        debug: process.env.NODE_ENV === 'production' ? undefined : message,
      },
      { status: 500, headers: { 'x-request-id': requestId } }
    );
  }
}

// Reject non-POST methods explicitly for clearer 405 responses.
export async function GET() {
  return NextResponse.json(
    { error: { code: 'method_not_allowed', message: 'Use POST' } },
    { status: 405, headers: { allow: 'POST' } }
  );
}
