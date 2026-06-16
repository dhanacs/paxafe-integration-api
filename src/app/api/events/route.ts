import { NextRequest, NextResponse } from 'next/server';
import { desc, eq, and } from 'drizzle-orm';
import { db } from '@/db/client';
import { webhookEvents } from '@/db/schema';
import { authenticate } from '@/lib/auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/events — list recent webhook events, newest first.
 *
 * Query params:
 *   limit    (default 25, max 100)
 *   status   (filter by 'persisted', 'rejected', etc.)
 *   imei     (filter by device IMEI)
 *
 * Auth: same API key as the webhook. In a real deployment this would be a
 * separate role (read-only key), but keeping it single-key here for brevity.
 */
export async function GET(req: NextRequest) {
  const auth = authenticate(req.headers.get('x-api-key'));
  if (!auth.ok) {
    return NextResponse.json(
      { error: { code: 'unauthorized', message: 'Invalid or missing API key' } },
      { status: 401 }
    );
  }

  const url = new URL(req.url);
  const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit') ?? 25)));
  const status = url.searchParams.get('status');
  const imei = url.searchParams.get('imei');

  const conditions = [];
  if (status) conditions.push(eq(webhookEvents.status, status));
  if (imei) conditions.push(eq(webhookEvents.deviceImei, imei));

  const rows = await db
    .select({
      id: webhookEvents.id,
      receivedAt: webhookEvents.receivedAt,
      provider: webhookEvents.provider,
      status: webhookEvents.status,
      deviceImei: webhookEvents.deviceImei,
      deviceId: webhookEvents.deviceId,
      errorMessage: webhookEvents.errorMessage,
      processingMs: webhookEvents.processingMs,
    })
    .from(webhookEvents)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(webhookEvents.receivedAt))
    .limit(limit);

  return NextResponse.json({ count: rows.length, events: rows });
}
