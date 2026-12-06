import { handle, jsonObject, preflight } from '@/lib/api';
import { updateRecords } from '@/lib/agents';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;
export async function POST(req: Request) {
  return handle(async () => {
    return updateRecords(await jsonObject(req), false);
  });
}
