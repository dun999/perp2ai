import { handle, jsonObject, preflight } from '@/lib/api';
import { withdraw } from '@/lib/trading';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;

export async function POST(req: Request) {
  return handle(async () => {
    return withdraw(await jsonObject(req));
  });
}
