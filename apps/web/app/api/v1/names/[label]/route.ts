import { handle, preflight } from '@/lib/api';
import { nameStatus } from '@/lib/agents';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;

/** Whether <label>.perp2ai.eth is valid and free. */
export async function GET(_req: Request, { params }: { params: Promise<{ label: string }> }) {
  return handle(async () => nameStatus(decodeURIComponent((await params).label)));
}
