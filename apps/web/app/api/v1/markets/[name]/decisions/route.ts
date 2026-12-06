import { handle, intParam, nameParam, preflight } from '@/lib/api';
import { marketDecisions } from '@/lib/agents';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;

/** The AI trader's decision rounds for this market, newest first, as published on HCS. */
export async function GET(req: Request, { params }: { params: Promise<{ name: string }> }) {
  return handle(async () => marketDecisions(nameParam((await params).name), intParam(new URL(req.url), 'limit', 30, 1, 100)));
}
