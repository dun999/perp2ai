import { handle, preflight } from '@/lib/api';
import { getMarkets } from '@/lib/server';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;

export async function GET() {
  return handle(() => getMarkets());
}
