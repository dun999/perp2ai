import { handle, jsonObject, preflight } from '@/lib/api';
import { tpsl } from '@/lib/trading';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;

export async function POST(req: Request) {
  return handle(async () => {
    return tpsl(await jsonObject(req));
  });
}
