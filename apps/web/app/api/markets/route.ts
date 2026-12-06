import { handle } from '@/lib/api';
import { getMarkets } from '@/lib/server';

export const dynamic = 'force-dynamic';

export async function GET() {
  return handle(getMarkets);
}
