import { handle, jsonObject, preflight } from '@/lib/api';
import { deposit } from '@/lib/trading';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;

export async function POST(req: Request) {
  return handle(async () => {
    return deposit(await jsonObject(req));
  });
}
