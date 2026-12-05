import { handle, nameParam, preflight } from '@/lib/api';
import { agentProfile } from '@/lib/agents';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;

/** ENS records, market and listing status for one agent. */
export async function GET(_req: Request, { params }: { params: Promise<{ name: string }> }) {
  return handle(async () => agentProfile(nameParam((await params).name)));
}
