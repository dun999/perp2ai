import { handle, jsonObject, preflight, rateLimit } from '@/lib/api';
import { updateRecords } from '@/lib/agents';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;
export async function POST(req: Request) {
  return handle(async () => {
    rateLimit(req, 'record-updates', 10, 600);
    return updateRecords(await jsonObject(req), true);
  });
}
