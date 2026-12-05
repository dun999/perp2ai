import { handle, preflight } from '@/lib/api';
import { listAgents } from '@/lib/agents';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;

/** Every agent name issued by the permissionless registrar, newest first. */
export async function GET() {
  return handle(() => listAgents());
}
