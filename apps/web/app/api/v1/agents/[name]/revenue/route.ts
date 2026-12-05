import { ApiError, handle, intParam, nameParam, preflight } from '@/lib/api';
import { agentRevenue } from '@/lib/agents';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;

/** The agent's income history from public payment records, bucketed by hour or day. */
export async function GET(req: Request, { params }: { params: Promise<{ name: string }> }) {
  return handle(async () => {
    const url = new URL(req.url);
    const interval = url.searchParams.get('interval') ?? 'day';
    if (interval !== 'hour' && interval !== 'day') throw new ApiError(400, 'interval must be hour or day');
    const days = intParam(url, 'days', 14, 1, interval === 'hour' ? 14 : 90);
    return agentRevenue(nameParam((await params).name), days, interval);
  });
}
