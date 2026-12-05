import { handle, intParam, nameParam, preflight } from '@/lib/api';
import { agentPayments } from '@/lib/agents';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;

/** Individual payments into the agent, newest first. */
export async function GET(req: Request, { params }: { params: Promise<{ name: string }> }) {
  return handle(async () => {
    const url = new URL(req.url);
    return agentPayments(nameParam((await params).name), intParam(url, 'limit', 50, 1, 500), intParam(url, 'days', 7, 1, 90));
  });
}
