import { handle, intParam, nameParam, preflight } from '@/lib/api';
import { marketHistory } from '@/lib/agents';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;

/** Index reports, hourly funding and trades for one market. `from` is a unix time in seconds. */
export async function GET(req: Request, { params }: { params: Promise<{ name: string }> }) {
  return handle(async () => {
    const url = new URL(req.url);
    return marketHistory(nameParam((await params).name), intParam(url, 'from', 0, 0, 2 ** 40));
  });
}
