import { ingest } from '@/server/telemetry-queue/handler.cjs';

export const runtime = 'nodejs';
// Both explicit approvals stay mandatory. Quality is armed here, but the
// dashboard keeps its legacy source until queue_latest catches up on commit.
// No request, first upload or settings on another site can enable this route.
export async function POST(request: Request) {
  return ingest(request, {
    enabled: process.env.NODE_ENV === 'production' &&
      (!process.env.VERCEL_ENV || process.env.VERCEL_ENV === 'production') &&
      process.env.GOLDDROP_QUEUE_INGEST_ENABLED === 'true' &&
      process.env.TELEMETRY_QUEUE_QUALITY_ENABLED === 'true',
    token: process.env.GOLDDROP_QUEUE_INGEST_TOKEN === process.env.TELEMETRY_INGEST_TOKEN
      ? undefined : process.env.GOLDDROP_QUEUE_INGEST_TOKEN,
    attachWeather: async (site: string, ids: string[]) => {
      const { attachSavedEventWeather } = await import('@/server/saved-event-weather');
      return attachSavedEventWeather(site, ids);
    },
    database: async () => {
      const { db } = await import('@/lib/db');
      const adapt = (tx: Pick<typeof db, '$queryRawUnsafe'>) => ({
        query: async (sql: string, values: unknown[] = []) => ({ rows: await tx.$queryRawUnsafe(sql, ...values.map(v => typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v) ? new Date(v) : v)) })
      });
      return { transaction: (fn: (tx: ReturnType<typeof adapt>) => Promise<void>) => db.$transaction(async tx => {
        // Prisma Date parameters are timestamptz. Existing application timestamp
        // columns store UTC without a zone; prevent host/server timezone shifts.
        await tx.$executeRawUnsafe("SET LOCAL TIME ZONE 'UTC'");
        return fn(adapt(tx));
      }, { timeout: 20000 }) };
    }
  });
}
