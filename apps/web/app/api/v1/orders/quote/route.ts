import { handle, jsonObject, preflight, rateLimit } from '@/lib/api';
import { order } from '@/lib/trading';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;

export async function POST(req: Request) {
  return handle(async () => {
    rateLimit(req, 'order-quotes', 12, 60);
    return order(await jsonObject(req), false);
  });
}
