import { neon } from '@neondatabase/serverless';
import { drizzle, type NeonHttpDatabase } from 'drizzle-orm/neon-http';
import * as schema from './schema';

/**
 * Lazy-init Postgres client.
 *
 * The Neon driver validates the connection string at construction time, so
 * we can't build it at module load if the env var isn't a real URL (which
 * is the case during `next build` on Vercel — the route modules are imported
 * for static analysis without env vars set).
 *
 * Wrapping in a Proxy lets us defer the actual `neon()` call until the first
 * query, while still exposing the normal Drizzle API.
 */

type DB = NeonHttpDatabase<typeof schema>;

let cached: DB | null = null;

function getDb(): DB {
  if (cached) return cached;
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error('DATABASE_URL is not set. See .env.example.');
  }
  const sql = neon(url);
  cached = drizzle(sql, { schema });
  return cached;
}

// Proxy exposing the Drizzle API. Each property/method access forwards to the
// real client, instantiated on demand.
export const db = new Proxy({} as DB, {
  get(_target, prop) {
    const real = getDb();
    const value = (real as unknown as Record<string | symbol, unknown>)[prop as string | symbol];
    return typeof value === 'function' ? value.bind(real) : value;
  },
});

export { schema };
