/**
 * Minimal structured JSON logger.
 *
 * Why not pino/winston? Vercel serverless functions emit to stdout, which is
 * picked up by their log drains as-is. A plain console.log of a JSON object
 * gets parsed by their dashboard and any external log aggregator we wire up
 * later. Adding a dependency for this is premature.
 *
 * Anything user-supplied (raw payload bodies, headers) should NOT be logged
 * here — only metadata. The full payload lives in webhook_events.raw_payload
 * for forensics.
 */

type Level = 'debug' | 'info' | 'warn' | 'error';

export interface LogContext {
  requestId?: string;
  route?: string;
  deviceImei?: string;
  status?: string;
  durationMs?: number;
  [k: string]: unknown;
}

function emit(level: Level, message: string, ctx?: LogContext) {
  const entry = {
    level,
    timestamp: new Date().toISOString(),
    message,
    ...ctx,
  };
  // Always one line; serverless log collectors prefer it.
  const line = JSON.stringify(entry);
  if (level === 'error') console.error(line);
  else console.log(line);
}

export const log = {
  debug: (m: string, ctx?: LogContext) => emit('debug', m, ctx),
  info: (m: string, ctx?: LogContext) => emit('info', m, ctx),
  warn: (m: string, ctx?: LogContext) => emit('warn', m, ctx),
  error: (m: string, ctx?: LogContext) => emit('error', m, ctx),
};

export function newRequestId(): string {
  return (
    'req_' +
    Date.now().toString(36) +
    '_' +
    Math.random().toString(36).slice(2, 10)
  );
}
