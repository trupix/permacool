import {createHash, timingSafeEqual} from 'node:crypto';
import {database} from '@/server/golddrop-archive/worker.cjs';
import {openLabDrive} from '@/server/golddrop-archive/store.cjs';
import {runFleet} from '@/server/lab-archive/tracker.cjs';

export const maxDuration = 240;
const digest = (value:string) => createHash('sha256').update(value).digest();
const json = (body:object,status:number) => Response.json(body,{status,headers:{'Cache-Control':'no-store'}});

// No schedule is registered by this change. Never accept a scope, folder,
// retention age or cleanup instruction from a request.
export async function GET(request: Request) {
  if (request.method!=='GET' || process.env.VERCEL_ENV!=='production' ||
      process.env.LAB_ARCHIVE_MODE!=='copy-only') return json({},404);
  const secret=process.env.CRON_SECRET;
  if (!secret || !timingSafeEqual(digest(request.headers.get('authorization') || ''),digest('Bearer '+secret)))
    return json({},401);
  if (new URL(request.url).search || process.env.GOLDDROP_ARCHIVE_MODE || process.env.GOLDDROP_ARCHIVE_PRUNE)
    return json({},409);
  try {
    const {db}=await import('@/lib/db');
    const summary=await runFleet(database(db),openLabDrive);
    console.info('Lab archive copy-only',summary);
    return json(summary,summary.failed ? 503 : 200);
  } catch {
    console.error('Lab archive tracking unavailable');
    return json({error:'tracking_failed'},503);
  }
}
