import { handle, preflight } from '@/lib/api';
import { accountSummary, addressParam } from '@/lib/trading';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;

export async function GET(_req: Request, { params }: { params: Promise<{ address: string }> }) {
  return handle(async () => accountSummary(addressParam((await params).address, 'account')));
}
